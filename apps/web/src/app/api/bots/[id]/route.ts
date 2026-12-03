import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot, parseBotKnowledge, parseBotTools } from "@/lib/bots/context";
import { archivePatch, validateBotUpdate } from "@/lib/bots/validation";

export const runtime = "nodejs";

/**
 * 0041 — transições de ciclo de vida (arquivar/restaurar) exigem o control
 * plane do computador saudável. FAIL-CLOSED: a sessão viva do bot é encerrada
 * ANTES da transição persistir; se o encerramento falhar (mesmo após retries),
 * a transição é RECUSADA (503) e o estado permanece consistente:
 *  - arquivar sem conseguir fechar deixaria um computador rodando para um bot
 *    que "não executa" (órfão até o sweep por lease — inaceitável);
 *  - restaurar sem conseguir limpar faria o bot herdar uma sessão órfã
 *    antiga — que além de indevida BLOQUEIA a reserva de um computador novo
 *    (índice único por usuário+bot) até o sweep.
 * Isolamento preservado: `closeForBot` só toca em sessões de (userId, botId).
 * O sweep por lease da 0031 segue como rede de segurança para órfãos
 * pré-existentes; aqui a garantia é que NENHUMA nova transição os crie.
 */
const CLOSE_RETRY_ATTEMPTS = 3;
const CLOSE_RETRY_DELAY_MS = 150;

class ComputerControlPlaneUnavailable extends Error {
  constructor(cause: unknown) {
    super("computer control plane unavailable");
    this.name = "ComputerControlPlaneUnavailable";
    this.cause = cause;
  }
}

async function closeBotComputerSessionStrict(userId: string, botId: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= CLOSE_RETRY_ATTEMPTS; attempt++) {
    try {
      const { computerSessions } = await import("@/lib/computer/sessionManager");
      // `false` = nenhuma sessão viva para este bot: sucesso (idempotente).
      await computerSessions.closeForBot(userId, botId);
      return;
    } catch (err) {
      lastError = err;
      console.error(
        `[api/bots/[id]] falha ao encerrar sessão do computador (tentativa ${attempt}/${CLOSE_RETRY_ATTEMPTS})`,
        err
      );
      if (attempt < CLOSE_RETRY_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, CLOSE_RETRY_DELAY_MS * attempt));
      }
    }
  }
  throw new ComputerControlPlaneUnavailable(lastError);
}

function controlPlaneUnavailableResponse(err: unknown) {
  console.error("[api/bots/[id]] transição recusada: control plane do computador indisponível", err);
  return NextResponse.json(
    {
      error:
        "Control plane do computador indisponível: a transição não foi aplicada para não deixar sessão órfã. Tente novamente.",
      code: "COMPUTER_CONTROL_PLANE_UNAVAILABLE",
    },
    { status: 503 }
  );
}

/** Normaliza jsonb (tools/knowledge) antes de sair para o editor. */
function serializeBot<T extends { tools: unknown; knowledge: unknown }>(bot: T) {
  return { ...bot, tools: parseBotTools(bot.tools), knowledge: parseBotKnowledge(bot.knowledge) };
}

/**
 * GET / PATCH / DELETE de um bot.
 *
 * Isolamento: toda operação passa por `loadOwnedBot`, que filtra por
 * `id + userId + kind='bot'`. Bot de outro usuário responde 404 — nunca 403 —
 * para não revelar a existência do recurso.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await params;
  try {
    const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
    if (!bot) return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });
    return NextResponse.json({ bot: serializeBot(bot) });
  } catch (err) {
    console.error("[GET /api/bots/[id]]", err);
    return NextResponse.json({ error: "Erro ao carregar bot." }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await params;
  try {
    const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
    if (!bot) return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });

    const body = await req.json().catch(() => null);
    if (body === null || typeof body !== "object") {
      return NextResponse.json({ error: "Corpo da requisição inválido." }, { status: 400 });
    }
    const record = body as Record<string, unknown>;

    // Favoritar/desfavoritar é uma ação isolada e sempre permitida.
    if (typeof record.isFavorite === "boolean" && Object.keys(record).length === 1) {
      const updated = await getDb()
        .update(agents)
        .set({ isFavorite: record.isFavorite, updatedAt: new Date() })
        .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
        .returning();
      return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
    }

    // Arquivar/restaurar também é ação isolada (soft delete). Ambas as
    // direções passam pelo encerramento ESTRITO da sessão do computador:
    // arquivar fecha a sessão viva; restaurar limpa qualquer sessão órfã
    // antiga (nunca herdar). Falha do control plane recusa a transição (503).
    if (typeof record.isArchived === "boolean" && Object.keys(record).length === 1) {
      try {
        await closeBotComputerSessionStrict(user.id, id);
      } catch (err) {
        return controlPlaneUnavailableResponse(err);
      }
      const updated = await getDb()
        .update(agents)
        .set({ ...archivePatch(record.isArchived), updatedAt: new Date() })
        .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
        .returning();
      return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
    }

    const parsed = validateBotUpdate(body);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error, field: parsed.field }, { status: 400 });
    }

    const patch: Record<string, unknown> = { ...parsed.value, updatedAt: new Date() };
    if (parsed.value.status !== undefined) {
      // status e isArchived são a mesma decisão de ciclo de vida.
      patch.isArchived = parsed.value.status === "archived";
    }

    // Mesma política da via isArchived: transição de ciclo de vida exige o
    // control plane saudável (fechar antes de persistir; nunca herdar órfã).
    if (typeof patch.isArchived === "boolean") {
      try {
        await closeBotComputerSessionStrict(user.id, id);
      } catch (err) {
        return controlPlaneUnavailableResponse(err);
      }
    }

    const updated = await getDb()
      .update(agents)
      .set(patch)
      .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
      .returning();
    return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
  } catch (err) {
    console.error("[PATCH /api/bots/[id]]", err);
    return NextResponse.json({ error: "Erro ao atualizar bot." }, { status: 500 });
  }
}

/**
 * DELETE = arquivamento lógico (sem apagar histórico).
 * As conversas do bot continuam existindo; o FK `conversations.bot_id`
 * é `ON DELETE SET NULL`, então mesmo uma limpeza física não destrói chats.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await params;
  try {
    const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
    if (!bot) return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });

    // Fail-closed: encerra a sessão viva ANTES de arquivar; se o control
    // plane falhar, o arquivamento é recusado (nenhum órfão criado).
    try {
      await closeBotComputerSessionStrict(user.id, id);
    } catch (err) {
      return controlPlaneUnavailableResponse(err);
    }
    const updated = await getDb()
      .update(agents)
      .set({ ...archivePatch(true), updatedAt: new Date() })
      .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
      .returning();
    return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null, archived: true });
  } catch (err) {
    console.error("[DELETE /api/bots/[id]]", err);
    return NextResponse.json({ error: "Erro ao arquivar bot." }, { status: 500 });
  }
}
