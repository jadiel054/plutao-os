/**
 * 0041 — Escritório Digital: COMPUTADOR INDEPENDENTE POR BOT.
 *
 * O computador é identificado PELO BOT (user_id + bot_id em
 * `computer_sessions.bot_id`), não pela "conversa mais recente". A
 * exclusividade é garantida no PostgreSQL (índice parcial único
 * `computer_sessions_bot_live_uidx (user_id, bot_id) WHERE closed_at IS
 * NULL AND bot_id IS NOT NULL`): bots diferentes do mesmo usuário têm
 * sessões simultâneas; sessões genéricas do Navegador têm política
 * separada e nunca bloqueiam a equipe.
 *
 * GET    — view DURÁVEL da sessão do bot (fonte entre instâncias Vercel).
 * POST   — reserva atômica por usuário+bot; cria a conversa de chat do bot
 *          se ainda não existir (a sessão do bot é sempre vinculada a uma
 *          conversa REAL do dono: o stream de tela é autorizado por
 *          ownership de conversa — nunca por id sintético).
 * DELETE — encerra APENAS a sessão deste bot; nenhuma outra sessão (de
 *          outro bot ou genérica) é afetada.
 *
 * Isolamento: bot precisa pertencer ao usuário (404 para terceiros —
 * nunca 403). Bot arquivado não liga computador (409, fail-closed,
 * coerente com o runtime).
 */
import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { conversations } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { sanitizeTitle } from "@/lib/security/sanitize";
import { computerSessions } from "@/lib/computer/sessionManager";
import { PersistenceUnavailableError } from "@/lib/computer/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SessionView = Awaited<ReturnType<typeof computerSessions.durableViewForBot>>;

function persistenceUnavailable() {
  return NextResponse.json(
    {
      error: "PERSISTENCE_UNAVAILABLE",
      message:
        "Control plane durável indisponível (tabela computer_sessions ausente ou Neon inacessível) — nenhuma sessão real será aberta em produção.",
    },
    { status: 503, headers: { "Cache-Control": "no-store" } }
  );
}

/** Conversa de chat REAL do bot (mais recente); a sessão do bot é vinculada a ela. */
async function findBotChat(botId: string, userId: string) {
  const rows = await getDb()
    .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
    .from(conversations)
    .where(and(eq(conversations.botId, botId), eq(conversations.userId, userId)))
    .orderBy(desc(conversations.updatedAt))
    .limit(1);
  return rows[0] ?? null;
}

function computerPayload(
  view: SessionView,
  chat: { id: string; title: string; updatedAt: Date | null } | null
) {
  const live = view.status === "ready" || view.status === "reconnecting";
  const conversationId = view.sessionId ? (view.conversationId ?? chat?.id ?? null) : null;
  return {
    status: view.status,
    controller: view.controller,
    sessionId: view.sessionId,
    conversationId,
    botId: view.botId,
    activeElsewhere: view.activeElsewhere,
    channelOwner: view.channelOwner,
    unitsUsed: view.unitsUsed,
    unitsBudget: view.unitsBudget,
    error: view.error,
    persist: view.persist,
    // Stream REAL de tela — sempre pela conversa real da sessão (o stream
    // valida ownership da conversa); nunca id sintético.
    streamUrl:
      live && conversationId
        ? `/api/computer/${encodeURIComponent(conversationId)}/screen/stream`
        : null,
    sessionUrl: conversationId
      ? `/api/computer/${encodeURIComponent(conversationId)}/session`
      : null,
  };
}

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  let view: SessionView;
  try {
    view = await computerSessions.durableViewForBot(user.id, id);
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) return persistenceUnavailable();
    throw error;
  }
  const chat = await findBotChat(id, user.id).catch(() => null);

  return NextResponse.json(
    {
      bot: {
        id: bot.id,
        name: bot.name,
        isArchived: Boolean(bot.isArchived) || bot.status === "archived",
      },
      chat,
      computer: computerPayload(view, chat),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });
  if (bot.isArchived || bot.status === "archived") {
    return NextResponse.json(
      {
        error: "BOT_ARCHIVED",
        message: "Bot arquivado: o computador permanece desligado até a restauração.",
      },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Conversa REAL do dono (cria se ainda não existir) — a sessão do bot
  // precisa dela para o stream de tela autorizado por ownership.
  let chat = await findBotChat(id, user.id);
  if (!chat) {
    try {
      const now = new Date();
      const inserted = await getDb()
        .insert(conversations)
        .values({
          userId: user.id,
          botId: bot.id,
          title: sanitizeTitle(`Computador de ${bot.name}`.slice(0, 200)) || "Nova conversa",
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt });
      chat = inserted[0] ?? null;
    } catch (err) {
      console.error("[api/bots/computer] falha ao criar conversa do bot", err);
      return NextResponse.json(
        { error: "CHAT_CREATE_FAILED", message: "Falha ao criar a conversa de trabalho do bot." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
  }
  if (!chat) {
    return NextResponse.json(
      { error: "CHAT_CREATE_FAILED", message: "Falha ao resolver a conversa de trabalho do bot." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  // RESERVA ATÔMICA por usuário+bot (gate no PostgreSQL — índice parcial
  // único; 23505 de qualquer instância Vercel → 409 SESSION_LIMIT).
  const result = await computerSessions.reserve({
    conversationId: chat.id,
    userId: user.id,
    botId: bot.id,
  });
  if (!result.ok) {
    const map: Record<string, { status: number; message: string }> = {
      SESSION_LIMIT: {
        status: 409,
        message: "Este bot já tem uma sessão de computador ativa. Encerre-a para iniciar outra.",
      },
      // Corrida arquivamento × reserva decidida NO GATE DO BANCO (INSERT...
      // SELECT com EXISTS em agents): a checagem de rota viu o bot ativo,
      // mas o arquivamento comitou antes do INSERT — recusado atomicamente.
      BOT_ARCHIVED: {
        status: 409,
        message: "Bot arquivado: o computador permanece desligado até a restauração.",
      },
      // 0042 — CONFIRMAÇÃO DE RESERVA: o navegador chegou a ser criado, mas
      // a reserva durável foi encerrada durante a criação (arquivamento de
      // outra instância, sweep ou fechamento explícito). O navegador é
      // descartado e nada fica ativo.
      RESERVATION_CANCELLED: {
        status: 409,
        message:
          "A reserva do computador foi encerrada durante a inicialização (estado do bot mudou ou a sessão foi encerrada). Tente novamente.",
      },
      QUOTA_EXHAUSTED: {
        status: 402,
        message:
          "Cota mensal do provedor do computador acabou — novas sessões estão bloqueadas. Nenhuma cobrança será feita.",
      },
      PROVIDER_UNCONFIGURED: {
        status: 503,
        message:
          "Computador remoto não configurado no servidor (provedor exige token/endpoint de ambiente). Nada foi cobrado.",
      },
      PERSISTENCE_UNAVAILABLE: {
        status: 503,
        message:
          "Control plane durável indisponível (tabela computer_sessions ausente ou Neon inacessível) — nenhuma sessão real será aberta em produção.",
      },
      PROVIDER_UNAVAILABLE: {
        status: 503,
        message: "Falha ao conectar ao Chromium remoto.",
      },
    };
    const mapped = map[result.reason] ?? { status: 503, message: "Falha ao iniciar a sessão do bot." };
    const message =
      (result.reason === "PROVIDER_UNAVAILABLE" || result.reason === "QUOTA_EXHAUSTED") &&
      result.detail
        ? result.detail
        : mapped.message;
    return NextResponse.json(
      { error: result.reason, message },
      { status: mapped.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  let view: SessionView;
  try {
    view = await computerSessions.durableViewForBot(user.id, id);
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) return persistenceUnavailable();
    throw error;
  }
  return NextResponse.json(
    { chat, computer: computerPayload(view, chat) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  let closed: boolean;
  try {
    closed = await computerSessions.closeForBot(user.id, id);
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) return persistenceUnavailable();
    throw error;
  }
  if (!closed) {
    return NextResponse.json(
      { error: "SESSION_NOT_FOUND", message: "Nenhuma sessão de computador ativa deste bot." },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  let view: SessionView;
  try {
    view = await computerSessions.durableViewForBot(user.id, id);
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) return persistenceUnavailable();
    throw error;
  }
  const chat = await findBotChat(id, user.id).catch(() => null);
  return NextResponse.json(
    { chat, computer: computerPayload(view, chat) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
