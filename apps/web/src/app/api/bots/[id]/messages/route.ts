import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import {
  enqueueBotInboxProcessing,
  isBotMessageKind,
  listBotNetworkMessages,
  markBotMessagesRead,
  sendNetworkMessage,
} from "@/lib/bots/network";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Comunicação interna do bot (rede corporativa, tabela bot_messages).
 * GET: histórico do bot (enviado + recebido), distinguindo vazio/falha.
 * POST: usuário envia mensagem interna direta ao bot (sender = user) e a
 * entrega REAL é enfileirada no runtime durável via inbox idempotente —
 * persistir a mensagem não significa "entregue/processado".
 * Nix e bots usam as tools do runtime (bots.message / bots.delegate).
 */

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const { searchParams } = new URL(req.url);
  const limit = Number(searchParams.get("limit") ?? 50);
  const result = await listBotNetworkMessages(id, user.id, limit);
  if (!result.ok) {
    // Falha de consulta NUNCA vira lista vazia: a UI precisa distinguir.
    console.error("[GET /api/bots/[id]/messages] QUERY_FAILED", result.code);
    return NextResponse.json({ ok: false, error: "QUERY_FAILED" }, { status: 500 });
  }
  if (searchParams.get("markRead") === "1") {
    await markBotMessagesRead(id, user.id);
  }
  return NextResponse.json({ ok: true, messages: result.messages });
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

    // Entrega real: a mensagem vira item de inbox idempotente e o processamento
    // é enfileirado no runtime durável (mesma fila, mesmos gates/allowlist).
    const delivery = await enqueueBotInboxProcessing({ messageId: result.message.id, userId: user.id });
    const deliveryPayload = delivery.ok
      ? {
          queued: delivery.queued || delivery.deduplicated,
          missionId: delivery.missionId,
          status: delivery.deduplicated ? "queued" : String(delivery.status || "queued").toLowerCase(),
          deduplicated: delivery.deduplicated,
        }
      : delivery.code === "DEPTH_LIMIT_REACHED"
        ? // Mensagem persistida, mas NÃO enfileirada: limite anti-loop atingido.
          { queued: false, missionId: null, status: "dropped", deduplicated: false }
        : { queued: false, missionId: null, status: "pending", deduplicated: false };

    return NextResponse.json({ message: result.message, delivery: deliveryPayload }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/bots/[id]/messages]", err);
    return NextResponse.json({ error: "Erro ao enviar mensagem." }, { status: 500 });
  }
}
