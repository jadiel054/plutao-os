/**
 * Fases 3+4 — ROTAS DO NAVEGADOR REAL (sessão do Computador do Plutão).
 *
 * POST   — cria/reserva a sessão (exclusividade garantida por índices
 *          parciais únicos no PostgreSQL: 1 sessão genérica viva por
 *          instalação; 1 sessão viva por usuário+bot quando a conversa
 *          pertence a um bot — bots distintos em paralelo; fail-closed por cota).
 * GET    — view saneada do estado (nunca token/endpoint do provedor).
 * DELETE — encerra a sessão da conversa (ação crítica confirmada na UI).
 *
 * Em toda rota: usuário autenticado + ownership da conversa. Segredos
 * ficam no servidor — o frontend só fala com o Plutão.
 */
import { NextRequest, NextResponse } from "next/server";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { checkConversationOwnership } from "@/app/api/conversations/[id]/route";
import { loadOwnedBot } from "@/lib/bots/context";
import {
  emitComputerState,
  releaseComputerControl,
} from "@/lib/chat/computer";
import { computerSessions } from "@/lib/computer/sessionManager";
import { PersistenceUnavailableError } from "@/lib/computer/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SessionErrorCode =
  | "PROVIDER_UNCONFIGURED"
  | "SESSION_LIMIT"
  | "QUOTA_EXHAUSTED"
  | "PROVIDER_UNAVAILABLE"
  | "PERSISTENCE_UNAVAILABLE"
  /** 0041 — corrida arquivamento × reserva decidida no gate do banco. */
  | "BOT_ARCHIVED"
  /** 0042 — reserva encerrada durante a criação do navegador (confirmação). */
  | "RESERVATION_CANCELLED";

const RESERVE_MESSAGES: Record<Exclude<SessionErrorCode, "PROVIDER_UNAVAILABLE">, { code: SessionErrorCode; message: string }> = {
  PROVIDER_UNCONFIGURED: {
    code: "PROVIDER_UNCONFIGURED",
    message:
      "Computador remoto não configurado no servidor (provedor exige token/endpoint de ambiente). Nada foi cobrado.",
  },
  PERSISTENCE_UNAVAILABLE: {
    code: "PERSISTENCE_UNAVAILABLE",
    message:
      "Control plane durável indisponível (tabela computer_sessions ausente ou Neon inacessível) — nenhuma sessão real será aberta em produção.",
  },
  SESSION_LIMIT: {
    code: "SESSION_LIMIT",
    message:
      "Já existe uma sessão do computador em andamento (limite do plano gratuito: 1 por instalação). Encerre-a para iniciar outra.",
  },
  BOT_ARCHIVED: {
    code: "BOT_ARCHIVED",
    message: "Bot arquivado: o computador permanece desligado até a restauração.",
  },
  RESERVATION_CANCELLED: {
    code: "RESERVATION_CANCELLED",
    message:
      "A reserva do computador foi encerrada durante a inicialização (estado do bot mudou ou a sessão foi encerrada). Tente novamente.",
  },
  QUOTA_EXHAUSTED: {
    code: "QUOTA_EXHAUSTED",
    message:
      "Cota gratuita do Browserless acabou neste mês — novas sessões estão bloqueadas. Nenhuma cobrança será feita.",
  },
};

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { conversationId } = await params;
  const check = await checkConversationOwnership(conversationId, user.id);
  if (check.status === 404) {
    return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
  }

  // View DURÁVEL (store no Neon): vale entre instâncias Vercel distintas.
  let view: Awaited<ReturnType<typeof computerSessions.durableView>>;
  try {
    view = await computerSessions.durableView(conversationId, user.id);
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) {
      return NextResponse.json(
        {
          error: "PERSISTENCE_UNAVAILABLE",
          message: "Control plane durável indisponível — estado do computador não pode ser resolvido.",
        },
        { status: 503 }
      );
    }
    throw error;
  }
  return NextResponse.json(
    {
      session: {
        sessionId: view.sessionId,
        status: view.status,
        controller: view.controller,
        provider: view.provider,
        createdAt: view.createdAt,
        leaseExpiresAt: view.leaseExpiresAt,
        lastSeenAt: view.lastSeenAt,
        unitsUsed: view.unitsUsed,
        unitsBudget: view.unitsBudget,
        error: view.error,
        activeElsewhere: view.activeElsewhere,
        elsewhere: view.elsewhere ?? null,
        channelOwner: view.channelOwner,
        persist: view.persist,
        limits: view.limits,
        screenEndpoint: view.sessionId
          ? `/api/computer/${encodeURIComponent(conversationId)}/screen/stream`
          : null,
        inputEndpoint: view.sessionId
          ? `/api/computer/${encodeURIComponent(conversationId)}/session/input`
          : null,
      },
      // Fatia D: UMA verdade de controle — o lease durável da sessão.
      // O controller legado derivado do último evento divergia do CAS
      // ("agente no controle" × "você no controle" na mesma tela).
      controller: view.controller,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { conversationId } = await params;
  const check = await checkConversationOwnership(conversationId, user.id);
  if (check.status === 404) {
    return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
  }

  // 0041 — Escritório Digital: a conversa pode pertencer a um bot. Nesse
  // caso a sessão nasce identificada PELO BOT (computer_sessions.bot_id) e
  // a exclusividade é por (usuário, bot) — bots diferentes do mesmo usuário
  // trabalham em paralelo. Conversa sem bot → política genérica da 0031.
  // Bot arquivado NÃO liga computador (fail-closed, coerente com o runtime).
  const botId = check.conversation?.botId ?? null;
  if (botId) {
    const bot = await loadOwnedBot(botId, user.id, { includeArchived: true });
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
  }

  // Ação explícita do dono (confirmação na tela): encerra a sessão
  // genérica anterior do próprio usuário e liga aqui. Controle
  // humano/outro usuário nunca são encerrados por esta rota.
  const body = (await req.json().catch(() => null)) as { action?: string } | null;
  if (!botId && body?.action === "close_previous_and_start") {
    let closed = false;
    try {
      closed = await computerSessions.closePreviousGeneric(user.id, conversationId);
    } catch (error) {
      if (error instanceof PersistenceUnavailableError) {
        return NextResponse.json(
          {
            error: "PERSISTENCE_UNAVAILABLE",
            message: "Control plane durável indisponível — o encerramento não foi confirmado. Tente novamente.",
          },
          { status: 503, headers: { "Cache-Control": "no-store" } }
        );
      }
      throw error;
    }
    if (!closed) {
      const view = await computerSessions.durableView(conversationId, user.id).catch(() => null);
      if (view?.elsewhere) {
        return NextResponse.json(
          {
            error: "SESSION_LIMIT",
            message:
              view.elsewhere.blockedBy === "human"
                ? "O computador está aberto em outra conversa sob o seu controle — devolva ou encerre lá antes de ligar aqui."
                : "O computador está ocupado por outra sessão agora — tente de novo em instantes.",
            session: { ...view },
            elsewhere: view.elsewhere,
          },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }
    }
  }

  const result = await computerSessions.reserve({ conversationId, userId: user.id, botId });
  if (!result.ok) {
    const code: { code: SessionErrorCode; message: string } =
      result.reason === "PROVIDER_UNAVAILABLE"
        ? {
            code: "PROVIDER_UNAVAILABLE",
            message: result.detail || "Falha ao conectar ao Chromium remoto.",
          }
        : RESERVE_MESSAGES[result.reason as Exclude<SessionErrorCode, "PROVIDER_UNAVAILABLE">];
    const message =
      result.reason === "SESSION_LIMIT"
        ? botId
          ? "Este bot já tem uma sessão de computador ativa. Encerre-a para iniciar outra."
          : (result.detail ?? RESERVE_MESSAGES.SESSION_LIMIT.message)
        : code.message;
    const status =
      result.reason === "SESSION_LIMIT" ||
      result.reason === "BOT_ARCHIVED" ||
      result.reason === "RESERVATION_CANCELLED"
        ? 409
        : result.reason === "QUOTA_EXHAUSTED"
          ? 402
          : 503;
    const durable = await computerSessions
      .durableView(conversationId, user.id)
      .catch(() => null);
    return NextResponse.json(
      {
        error: code.code,
        message,
        session: durable ?? computerSessions.view(conversationId, user.id),
        elsewhere: result.elsewhere ?? durable?.elsewhere ?? null,
        ...(result.reason === "SESSION_LIMIT" && !botId
          ? { action: "close_previous_and_start" }
          : {}),
      },
      { status, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Sessão nova nasce sob controle do AGENTE (default seguro).
  await emitComputerState(conversationId, "working", "navegador real conectado (sessão nova)");
  const createdView = computerSessions.view(conversationId, user.id);
  return NextResponse.json(
    {
      session: createdView,
      // Fatia D: UMA verdade de controle — o lease durável da sessão.
      controller: createdView.controller,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  const { conversationId } = await params;
  const check = await checkConversationOwnership(conversationId, user.id);
  if (check.status === 404) {
    return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
  }
  // Fail-closed honesto: falha de control plane no encerramento NÃO é
  // sucesso nem 500 genérico — o usuário vê o motivo e pode tentar de novo
  // (idempotente; o navegador remoto é coberto pelo TTL do provedor).
  let closed: boolean;
  try {
    closed = await computerSessions.closeConversation(conversationId, user.id);
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) {
      return NextResponse.json(
        {
          error: "PERSISTENCE_UNAVAILABLE",
          message: "Control plane durável indisponível — o encerramento não foi confirmado. Tente novamente.",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw error;
  }
  if (!closed) {
    return NextResponse.json(
      { error: "SESSION_NOT_FOUND", message: "Nenhuma sessão ativa desta conversa." },
      { status: 404 }
    );
  }
  await releaseComputerControl(conversationId).catch(() => undefined);
  await emitComputerState(conversationId, "idle", "sessão do navegador real encerrada").catch(() => undefined);
  return NextResponse.json(
    { session: computerSessions.view(conversationId, user.id) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
