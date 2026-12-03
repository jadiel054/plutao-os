import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot, parseBotKnowledge, parseBotTools } from "@/lib/bots/context";
import { archivePatch, validateBotUpdate } from "@/lib/bots/validation";

export const runtime = "nodejs";

/**
 * 0041 — arquivar/excluir (lógico) um bot encerra a SESSÃO VIVA do computador
 * dele: bots arquivados não executam, então nenhum computador pode continuar
 * rodando. Best-effort — falha de control plane não bloqueia o arquivamento
 * (o sweep da 0031 fecha a sessão por lease expirado como rede de segurança).
 */
async function closeBotComputerSession(userId: string, botId: string): Promise<void> {
  try {
    const { computerSessions } = await import("@/lib/computer/sessionManager");
    await computerSessions.closeForBot(userId, botId);
  } catch (err) {
    console.error("[api/bots/[id]] falha ao encerrar sessão do computador no arquivamento", err);
  }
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

    // Arquivar/restaurar também é ação isolada (soft delete).
    if (typeof record.isArchived === "boolean" && Object.keys(record).length === 1) {
      const updated = await getDb()
        .update(agents)
        .set({ ...archivePatch(record.isArchived), updatedAt: new Date() })
        .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
        .returning();
      if (record.isArchived) await closeBotComputerSession(user.id, id);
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

    const updated = await getDb()
      .update(agents)
      .set(patch)
      .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
      .returning();
    if (patch.isArchived === true) await closeBotComputerSession(user.id, id);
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

    const updated = await getDb()
      .update(agents)
      .set({ ...archivePatch(true), updatedAt: new Date() })
      .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
      .returning();
    await closeBotComputerSession(user.id, id);
    return NextResponse.json({ bot: updated[0] ? serializeBot(updated[0]) : null, archived: true });
  } catch (err) {
    console.error("[DELETE /api/bots/[id]]", err);
    return NextResponse.json({ error: "Erro ao arquivar bot." }, { status: 500 });
  }
}
