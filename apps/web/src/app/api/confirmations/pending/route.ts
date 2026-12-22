import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { createDb, runGates, runs } from "@plutao/db";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { listPendingGates } from "@/lib/connectors/gates";
import { describeWriteGate } from "@/lib/connectors/gateDetailView";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";
import { getRunStore } from "@/lib/runs/runStore";
import { expireGateForRun } from "@/lib/runs/gateView";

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

  let writeGates;
  try { writeGates = await listPendingGates(user.id); }
  catch { return NextResponse.json({ error: "CONFIRMATIONS_UNAVAILABLE", unknown: true }, { status: 503 }); }

  let runGateRows: Array<{
    id: string;
    kind: string;
    platform: string | null;
    createdAt: Date;
    expiresAt: Date | null;
    conversationId: string | null;
    botId: string | null;
    objective: string;
    runId: string;
    runStatus: string;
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
        runId: runs.id,
        runStatus: runs.status,
      })
      .from(runGates)
      .innerJoin(runs, eq(runGates.runId, runs.id))
      .where(
        and(eq(runs.userId, user.id), eq(runGates.status, "pending"))
      )
      .orderBy(desc(runGates.createdAt))
      .limit(20);
  } catch {
    return NextResponse.json({ error: "CONFIRMATIONS_UNAVAILABLE", unknown: true }, { status: 503 });
  }
  // F8: expiração/órfão fechados na mesma leitura do toast.
  try {
    const store = getRunStore(); const visible = [];
    for (const row of runGateRows) {
      const run = await store.getRun(row.runId);
      if (!run) continue;
      if (TERMINAL_RUN_STATUSES.includes(run.status)) {
        const { closeGate } = await import("@/lib/runs/runStore");
        await closeGate(store, { runId: run.id, epoch: run.epoch, outcome: "cancelled", actor: "harness", expectedGateId: row.id, payload: { reason: "gate órfão de run encerrado" } }).catch(()=>null);
        continue;
      }
      const resolution = await expireGateForRun(store, run);
      if (resolution.gate?.id === row.id) visible.push(row);
    }
    runGateRows = visible;
  } catch {
    return NextResponse.json({ error: "CONFIRMATIONS_UNAVAILABLE", unknown: true }, { status: 503 });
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
      runId: g.runId,
      botId: g.botId,
      objective: humanizeActivityText(g.objective, { maxLength: 140 }),
      createdAt: new Date(g.createdAt).toISOString(),
    })),
  });
}
