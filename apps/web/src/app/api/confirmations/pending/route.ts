import { NextResponse } from "next/server";
import { and, desc, eq, gt, isNull, notInArray, or } from "drizzle-orm";
import { createDb, runGates, runs } from "@plutao/db";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { listPendingGates } from "@/lib/connectors/gates";
import { describeWriteGate } from "@/lib/connectors/gateDetailView";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";

export const runtime = "nodejs";

/** Run encerrado não espera ninguém: gate pendente órfão de run
 * terminal (completed/failed/stopped/superseded) não vira toast. */
const TERMINAL_RUN_STATUSES = ["completed", "failed", "stopped", "superseded"];

/**
 * GET /api/confirmations/pending — confirmações pendentes do usuário
 * inteiro, para o toast em qualquer tela (spec do Jadiel: card dentro
 * do chat/sala; fora deles, toast clicável abre a descrição com
 * confirmar e rejeitar). Sem payload bruto, sem segredo.
 */
export async function GET() {
  const user = await getAuthOrGuestUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const writeGates = await listPendingGates(user.id).catch(() => []);

  let runGateRows: Array<{
    id: string;
    kind: string;
    platform: string | null;
    createdAt: Date;
    expiresAt: Date | null;
    conversationId: string | null;
    botId: string | null;
    objective: string;
  }> = [];
  try {
    const db = createDb();
    runGateRows = await db
      .select({
        id: runGates.id,
        kind: runGates.kind,
        platform: runGates.platform,
        createdAt: runGates.createdAt,
        expiresAt: runGates.expiresAt,
        conversationId: runs.conversationId,
        botId: runs.botId,
        objective: runs.objective,
      })
      .from(runGates)
      .innerJoin(runs, eq(runGates.runId, runs.id))
      .where(
        and(
          eq(runs.userId, user.id),
          notInArray(runs.status, TERMINAL_RUN_STATUSES),
          eq(runGates.status, "pending"),
          or(isNull(runGates.expiresAt), gt(runGates.expiresAt, new Date()))
        )
      )
      .orderBy(desc(runGates.createdAt))
      .limit(20);
  } catch {
    runGateRows = [];
  }

  return NextResponse.json({
    writeGates: writeGates.map((g) => ({
      id: g.id,
      provider: g.provider,
      capability: g.capability,
      target: g.target,
      summary: g.summary,
      contentPreview: g.contentPreview,
      createdAt: g.createdAt ? new Date(g.createdAt).toISOString() : null,
      expiresAt: g.expiresAt ? new Date(g.expiresAt).toISOString() : null,
      detail: describeWriteGate({
        provider: g.provider,
        capability: g.capability,
        target: g.target,
        summary: g.summary,
        payload: (g.payload ?? {}) as Record<string, unknown>,
        missionId: g.missionId,
      }),
    })),
    runGates: runGateRows.map((g) => ({
      id: g.id,
      kind: g.kind,
      platform: g.platform,
      conversationId: g.conversationId,
      botId: g.botId,
      objective: humanizeActivityText(g.objective, { maxLength: 140 }),
      createdAt: new Date(g.createdAt).toISOString(),
    })),
  });
}
