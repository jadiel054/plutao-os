import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import {
  isBotMessageKind,
  listBotNetworkMessages,
  markBotMessagesRead,
  sendNetworkMessage,
} from "@/lib/bots/network";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Comunicação interna do bot (rede corporativa, tabela bot_messages).
 * GET: histórico do bot (enviado + recebido). POST: usuário envia mensagem
 * interna direta ao bot (sender = user). Nix e bots usam as tools do runtime.
 */

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  try {
    const { searchParams } = new URL(req.url);
    const limit = Number(searchParams.get("limit") ?? 50);
    const messages = await listBotNetworkMessages(id, user.id, limit);
    if (searchParams.get("markRead") === "1") {
      await markBotMessagesRead(id, user.id);
    }
    return NextResponse.json({ messages });
  } catch (err) {
    console.error("[GET /api/bots/[id]/messages]", err);
    return NextResponse.json({ error: "Erro ao carregar comunicação." }, { status: 500 });
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });
  if (bot.isArchived || bot.status === "archived") {
    return NextResponse.json({ error: "BOT_ARCHIVED", message: "Bot arquivado não recebe mensagens." }, { status: 409 });
  }

  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
    const result = await sendNetworkMessage({
      userId: user.id,
      sender: { kind: "user", label: user.name ?? "Você" },
      recipient: { kind: "bot", id: id, label: bot.name },
      kind: isBotMessageKind(body.kind) && body.kind !== "delegation" ? body.kind : "message",
      subject: body.subject,
      body: body.body,
      missionId: typeof body.missionId === "string" ? body.missionId : null,
    });
    if (!result.ok) {
      const statusByCode: Record<string, number> = {
        INVALID_BODY: 400,
        INVALID_RECIPIENT: 404,
        INVALID_SENDER: 400,
        RECIPIENT_ARCHIVED: 409,
        MISSION_LIMIT_REACHED: 429,
        PERSIST_FAILED: 500,
      };
      return NextResponse.json(
        { error: result.code, message: "Não foi possível enviar a mensagem." },
        { status: statusByCode[result.code] ?? 400 }
      );
    }
    return NextResponse.json({ message: result.message }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/bots/[id]/messages]", err);
    return NextResponse.json({ error: "Erro ao enviar mensagem." }, { status: 500 });
  }
}
