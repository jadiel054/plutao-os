/**
 * CLAIM da fila (Fatia E): POST /api/chat/queue/claim
 * {conversationId,itemId} -> {claimed,item,runId,eventRecorded}.
 * Reivindicar é o DELETE atômico da linha enfileirada: só quem
 * reivindica despacha; claimed:false = outra aba/aparelho assumiu
 * (ou já foi descartado) — nunca despachar duplicado.
 */
import { NextRequest, NextResponse } from "next/server";
import { claimServerMessage } from "@/lib/chat/serverQueueServer";
import {
  invalidBody,
  isUuid,
  queueErrorResponse,
  readJsonBody,
  requireQueueUser,
} from "../httpHelpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const user = await requireQueueUser();
  if (user instanceof NextResponse) return user;
  const body = await readJsonBody(req);
  if (!body) return invalidBody();
  if (!isUuid(body.conversationId)) {
    return NextResponse.json(
      { error: "Conversa não encontrada.", code: "conversa_nao_encontrada" },
      { status: 404 }
    );
  }
  if (!isUuid(body.itemId)) {
    return NextResponse.json({
      claimed: false,
      item: null,
      runId: null,
      eventRecorded: false,
    });
  }
  try {
    const result = await claimServerMessage({
      userId: user.id,
      conversationId: body.conversationId,
      itemId: body.itemId,
    });
    return NextResponse.json({
      claimed: result.claimed,
      item: result.item,
      runId: result.runId,
      eventRecorded: result.eventRecorded,
    });
  } catch (err) {
    return queueErrorResponse(err, "POST /api/chat/queue/claim");
  }
}
