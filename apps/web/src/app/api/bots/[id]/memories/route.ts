import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { MEMORY_LIMITS, addBotMemory, deleteBotMemory, listBotMemories, supersedeBotMemory } from "@/lib/bots/memories";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Memória durável do bot (bot_memories). Isolada por bot e por usuário;
 * o usuário controla: adicionar, marcar desatualizada e excluir.
 */

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  try {
    const { searchParams } = new URL(req.url);
    const includeSuperseded = searchParams.get("all") === "1";
    const memories = await listBotMemories(id, user.id, { includeSuperseded });
    return NextResponse.json({ memories, limits: MEMORY_LIMITS });
  } catch (err) {
    console.error("[GET /api/bots/[id]/memories]", err);
    return NextResponse.json({ error: "Erro ao carregar memória." }, { status: 500 });
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });
  if (bot.isArchived || bot.status === "archived") {
    return NextResponse.json({ error: "BOT_ARCHIVED", message: "Bot arquivado não acumula nova memória." }, { status: 409 });
  }

  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
    const result = await addBotMemory(id, user.id, {
      content: body.content,
      kind: body.kind,
      source: "user",
    });
    if (!result.ok) {
      const statusByCode: Record<string, number> = {
        INVALID_CONTENT: 400,
        LIMIT_REACHED: 403,
        PERSIST_FAILED: 500,
      };
      return NextResponse.json({ error: result.code }, { status: statusByCode[result.code] ?? 400 });
    }
    return NextResponse.json({ memory: result.memory }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/bots/[id]/memories]", err);
    return NextResponse.json({ error: "Erro ao salvar memória." }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const memoryId = typeof body?.id === "string" ? body.id : "";
    if (!memoryId) return NextResponse.json({ error: "Informe o id da memória." }, { status: 400 });
    const ok = await supersedeBotMemory(id, user.id, memoryId);
    if (!ok) return NextResponse.json({ error: "MEMORY_NOT_FOUND" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[PATCH /api/bots/[id]/memories]", err);
    return NextResponse.json({ error: "Erro ao atualizar memória." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const { searchParams } = new URL(req.url);
  const memoryId = searchParams.get("id");
  if (!memoryId) return NextResponse.json({ error: "Informe ?id= da memória." }, { status: 400 });
  const removed = await deleteBotMemory(id, user.id, memoryId);
  if (!removed) return NextResponse.json({ error: "MEMORY_NOT_FOUND" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
