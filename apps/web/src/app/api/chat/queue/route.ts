/**
 * FILA DO COMPOSITOR NO SERVIDOR (Fatia E).
 *   POST   /api/chat/queue {conversationId,text,mode,clientId} -> {item,runId}
 *   GET    /api/chat/queue?conversationId -> {items}
 *   DELETE /api/chat/queue {conversationId,itemId} -> {discarded}
 * Claim (reivindicar para despachar) é POST /api/chat/queue/claim.
 * Dono da conversa conferido no serviço; erro nomeado em pt-BR.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  discardServerMessage,
  enqueueServerMessage,
  listServerQueue,
} from "@/lib/chat/serverQueueServer";
import {
  invalidBody,
  isUuid,
  queueErrorResponse,
  readJsonBody,
  requireQueueUser,
} from "./httpHelpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function conversationNotFound(): NextResponse {
  return NextResponse.json(
    { error: "Conversa não encontrada.", code: "conversa_nao_encontrada" },
    { status: 404 }
  );
}

export async function POST(req: NextRequest) {
  const user = await requireQueueUser();
  if (user instanceof NextResponse) return user;
  const body = await readJsonBody(req);
  if (!body) return invalidBody();
  if (!isUuid(body.conversationId)) return conversationNotFound();
  if (typeof body.text !== "string") return invalidBody();
  if (body.mode !== undefined && body.mode !== "queue" && body.mode !== "steer") {
    return NextResponse.json(
      { error: "Modo de fila inválido — use enfileirar ou enviar agora.", code: "modo_invalido" },
      { status: 400 }
    );
  }
  try {
    const result = await enqueueServerMessage({
      userId: user.id,
      conversationId: body.conversationId,
      text: body.text,
      mode: body.mode === "steer" ? "steer" : "queue",
      clientId: typeof body.clientId === "string" ? body.clientId : undefined,
    });
    return NextResponse.json({
      item: result.item,
      runId: result.runId,
      duplicate: result.duplicate,
    });
  } catch (err) {
    return queueErrorResponse(err, "POST /api/chat/queue");
  }
}

export async function GET(req: NextRequest) {
  const user = await requireQueueUser();
  if (user instanceof NextResponse) return user;
  const conversationId = req.nextUrl.searchParams.get("conversationId");
  if (!isUuid(conversationId)) return conversationNotFound();
  try {
    const items = await listServerQueue({
      userId: user.id,
      conversationId,
    });
    return NextResponse.json({ items });
  } catch (err) {
    return queueErrorResponse(err, "GET /api/chat/queue");
  }
}

export async function DELETE(req: NextRequest) {
  const user = await requireQueueUser();
  if (user instanceof NextResponse) return user;
  const body = await readJsonBody(req);
  if (!body) return invalidBody();
  if (!isUuid(body.conversationId)) return conversationNotFound();
  if (!isUuid(body.itemId)) {
    return NextResponse.json({ discarded: false });
  }
  try {
    const result = await discardServerMessage({
      userId: user.id,
      conversationId: body.conversationId,
      itemId: body.itemId,
    });
    return NextResponse.json(result);
  } catch (err) {
    return queueErrorResponse(err, "DELETE /api/chat/queue");
  }
}
