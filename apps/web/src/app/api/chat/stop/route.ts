/**
 * STOP no servidor (Fatia E): POST /api/chat/stop
 * {conversationId,botId?} -> {stopped:true,runId,status:"stopped"} ou
 * {stopped:false,reason,message,status:"not_stopped"} (idempotente:
 * parar sem nada em execução nomeia e não é erro).
 * O stop é terminal no log da missão e cancela espera pendente na
 * mesma transação; o loop confere antes do próximo passo e para.
 */
import { NextRequest, NextResponse } from "next/server";
import { stopActiveRun } from "@/lib/chat/serverQueueServer";
import {
  invalidBody,
  isUuid,
  queueErrorResponse,
  readJsonBody,
  requireQueueUser,
} from "../queue/httpHelpers";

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
  try {
    const result = await stopActiveRun({
      userId: user.id,
      conversationId: body.conversationId,
      botId: isUuid(body.botId) ? body.botId : null,
      executionInFlight: body.executionInFlight === true,
      // Objetivo que a tela lia: só nomeia sem objetivo real no servidor.
      objectiveHint:
        typeof body.objectiveHint === "string" && body.objectiveHint.trim()
          ? body.objectiveHint.trim().slice(0, 200)
          : null,
    });
    return NextResponse.json(result);
  } catch (err) {
    return queueErrorResponse(err, "POST /api/chat/stop");
  }
}
