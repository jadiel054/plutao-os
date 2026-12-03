import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot, parseBotKnowledge, parseBotTools } from "@/lib/bots/context";
import { archivePatch, validateBotUpdate } from "@/lib/bots/validation";

export const runtime = "nodejs";

/**
 * 0041 — transições de ciclo de vida (arquivar/restaurar) serializadas com a
 * reserva de computador POR GARANTIA COMPARTILHADA NO BANCO, não por checagens
 * independentes em TypeScript:
 *  - ARQUIVAR = commit do arquivamento PRIMEIRO → encerramento ESTRITO depois
 *    → REVERTER em falha definitiva. Uma vez comitado, o gate de reserva
 *    (INSERT ... SELECT com EXISTS em `agents`) recusa QUALQUER nova sessão
 *    para o bot — a janela de corrida fecha no PostgreSQL. A strict close
 *    em seguida encerra qualquer sessão criada na janela (reserva que passou
 *    antes do commit). Se o encerramento falhar definitivamente (3 retries),
 *    o arquivamento é REVERTIDO: o bot volta a ativo com a sessão que tinha
 *    antes — estado consistente, nada órfão, nada bloqueado; nova tentativa
 *    é idempotente e auto-cura.
 *  - RESTAURAR = encerramento ESTRITO ANTES do commit (higiene): o bot nunca
 *    herda sessão órfã antiga — que além de indevida BLOQUEIA a reserva de
 *    um computador novo (índice único por usuário+bot) até o sweep.
 *
 * Invariante pós-sucesso do arquivamento: nenhuma sessão viva do bot existe
 * e nenhuma pode ser criada. Isolamento preservado: `closeForBot` só toca em
 * sessões de (userId, botId). O sweep por lease da 0031 segue como rede de
 * segurança para órfãos pré-existentes.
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

async function updateBotRow(userId: string, id: string, patch: Record<string, unknown>) {
  return getDb()
    .update(agents)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(agents.id, id), eq(agents.userId, userId)))
    .returning();
}

/**
 * ARQUIVAR: commit → strict close → reverter em falha definitiva.
 * `extraPatch` carrega os demais campos do PATCH (aplicados no commit;
 * a reversão desfaz APENAS o ciclo de vida). Retorna as linhas atualizadas;
 * lança `ComputerControlPlaneUnavailable` quando o encerramento falha
 * (estado do ciclo de vida já REVERTIDO para ativo).
 */
async function archiveBotWithDurableClose(userId: string, id: string, extraPatch: Record<string, unknown> = {}) {
  // 1. COMMIT do arquivamento: a partir daqui o gate de reserva no banco
  //    recusa novas sessões deste bot (EXISTS is_archived = false falha).
  const updated = await updateBotRow(userId, id, { ...archivePatch(true), ...extraPatch });
  try {
    // 2. STRICT CLOSE: encerra a sessão viva (inclusive a criada na janela
    //    de corrida antes do commit). Idempotente (false = nada vivo: ok).
    await closeBotComputerSessionStrict(userId, id);
  } catch (err) {
    // 3. REVERT: sem confirmação durável do encerramento, o bot volta a
    //    ativo — a sessão (se ainda viva) pertence a um bot ativo, como
    //    antes da transição. Nada fica bloqueado; retry auto-cura.
    try {
      await updateBotRow(userId, id, archivePatch(false));
    } catch (revertErr) {
      // Reversão também falhou (banco instável): estado recuperável —
      // o sweep por lease encerra a sessão remanescente e a PRÓXIMA
      // transição (arquivar de novo ou restaurar) passa pelo strict close
      // e repara o estado. Registrado, nunca mascarado.
      console.error(
        "[api/bots/[id]] FALHA AO REVERTER arquivamento — recuperação: sweep por lease + próxima transição (strict close idempotente)",
        { cause: err, revertErr }
      );
    }
    throw new ComputerControlPlaneUnavailable(err);
  }
  return updated;
}

/**
 * RESTAURAR: strict close ANTES do commit (higiene) — nunca herda sessão
 * órfã. Lança `ComputerControlPlaneUnavailable` sem alterar o bot.
 */
async function restoreBotWithHygiene(userId: string, id: string, extraPatch: Record<string, unknown> = {}) {
  await closeBotComputerSessionStrict(userId, id);
  return updateBotRow(userId, id, { ...archivePatch(false), ...extraPatch });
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

    // Arquivar/restaurar também é ação isolada (soft delete). As direções
    // seguem protocolos distintos: arquivar = commit → close → reverter em
    // falha (invariante no banco); restaurar = close de higiene antes do
    // commit (nunca herdar órfã). Falha do control plane recusa (503).
    if (typeof record.isArchived === "boolean" && Object.keys(record).length === 1) {
      try {
        const updated = record.isArchived
          ? await archiveBotWithDurableClose(user.id, id)
          : await restoreBotWithHygiene(user.id, id);
        return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
      } catch (err) {
        if (err instanceof ComputerControlPlaneUnavailable) {
          return controlPlaneUnavailableResponse(err);
        }
        throw err;
      }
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

    // Mesma política da via isArchived isolada: os dois protocolos de ciclo
    // de vida (arquivar com reverter; restaurar com higiene prévia).
    if (typeof patch.isArchived === "boolean") {
      // Campos extras do PATCH acompanham o commit do ciclo de vida; a
      // reversão (arquivar) desfaz apenas o ciclo de vida.
      const extraPatch: Record<string, unknown> = { ...patch };
      delete extraPatch.isArchived;
      try {
        const updated = patch.isArchived
          ? await archiveBotWithDurableClose(user.id, id, extraPatch)
          : await restoreBotWithHygiene(user.id, id, extraPatch);
        return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null });
      } catch (err) {
        if (err instanceof ComputerControlPlaneUnavailable) {
          return controlPlaneUnavailableResponse(err);
        }
        throw err;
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

    // Fail-closed com garantia no banco: commit do arquivamento → strict
    // close (fecha inclusive sessões criadas na janela) → reverter em falha
    // definitiva (nenhum estado inconsistente ou bloqueado).
    try {
      const updated = await archiveBotWithDurableClose(user.id, id);
      return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null, archived: true });
    } catch (err) {
      if (err instanceof ComputerControlPlaneUnavailable) {
        return controlPlaneUnavailableResponse(err);
      }
      throw err;
    }
  } catch (err) {
    console.error("[DELETE /api/bots/[id]]", err);
    return NextResponse.json({ error: "Erro ao arquivar bot." }, { status: 500 });
  }
}
