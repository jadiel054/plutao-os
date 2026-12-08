import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { artifacts, auditEvents, executions, runtimeJobs, tasks } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { getOwnedMission, parseEvidence } from "@/lib/missions/ownership";
import { isPreviewableArtifactType } from "@/lib/missions/missionArtifacts";
import { verifyDefinitionOfDone } from "@/lib/missions/dod";
import { assessMissionRuntimeConsistency } from "@/lib/runtime/missionRuntimeConsistency";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id: missionId } = await ctx.params;
  const mission = await getOwnedMission(missionId, user.id);
  if (!mission) return NextResponse.json({ error: "Missão não encontrada" }, { status: 404 });

  try {
    const db = getDb();
    const [taskRows, executionRows, jobRows, telemetryRows, artifactRows] = await Promise.all([
      db
        .select({
          id: tasks.id,
          title: tasks.title,
          description: tasks.description,
          status: tasks.status,
          parentTaskId: tasks.parentTaskId,
          startedAt: tasks.startedAt,
          completedAt: tasks.completedAt,
          updatedAt: tasks.updatedAt,
        })
        .from(tasks)
        .where(eq(tasks.missionId, missionId))
        .orderBy(tasks.createdAt),
      db
        .select({
          id: executions.id,
          status: executions.status,
          currentTaskId: executions.currentTaskId,
          checkpoint: executions.checkpoint,
          checkpointAt: executions.checkpointAt,
          error: executions.error,
          startedAt: executions.startedAt,
          updatedAt: executions.updatedAt,
          completedAt: executions.completedAt,
          createdAt: executions.createdAt,
        })
        .from(executions)
        .where(and(eq(executions.missionId, missionId), eq(executions.userId, user.id)))
        .orderBy(desc(executions.createdAt))
        .limit(20),
      db
        .select({
          id: runtimeJobs.id,
          executionId: runtimeJobs.executionId,
          status: runtimeJobs.status,
          attempts: runtimeJobs.attempts,
          maxAttempts: runtimeJobs.maxAttempts,
          availableAt: runtimeJobs.availableAt,
          lockedAt: runtimeJobs.lockedAt,
          lastError: runtimeJobs.lastError,
          updatedAt: runtimeJobs.updatedAt,
          completedAt: runtimeJobs.completedAt,
        })
        .from(runtimeJobs)
        .where(and(eq(runtimeJobs.missionId, missionId), eq(runtimeJobs.userId, user.id)))
        .orderBy(desc(runtimeJobs.updatedAt))
        .limit(10),
      db
        .select({ id: auditEvents.id, type: auditEvents.type, payload: auditEvents.payload, createdAt: auditEvents.createdAt })
        .from(auditEvents)
        .where(and(eq(auditEvents.userId, user.id), eq(auditEvents.type, "runtime.telemetry")))
        .orderBy(desc(auditEvents.createdAt))
        .limit(100),
      // Front 2 — artefatos duráveis da missão (owner-checked por mission+user).
      db
        .select({
          id: artifacts.id,
          name: artifacts.name,
          type: artifacts.type,
          size: artifacts.size,
          metadata: artifacts.metadata,
          createdAt: artifacts.createdAt,
        })
        .from(artifacts)
        .where(and(eq(artifacts.missionId, missionId), eq(artifacts.userId, user.id)))
        .orderBy(desc(artifacts.createdAt))
        .limit(50),
    ]);

    const telemetry = telemetryRows.filter((row) => {
      const payload = row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : {};
      return payload.missionId === missionId;
    });
    const evidence = parseEvidence(mission.evidence);
    const dod = verifyDefinitionOfDone({
      objective: String(mission.objective ?? ""),
      definitionOfDone: mission.definitionOfDone,
      evidence,
    });
    // Reconciliação missão ↔ fila: o detalhe da missão precisa saber se há
    // execução em andamento sem job ativo (botão "Retomar missão").
    const runtimeConsistency = assessMissionRuntimeConsistency({
      missionStatus: mission.status,
      execution: executionRows[0] ?? null,
      jobs: jobRows,
    });

    // Front 2 — só metadados públicos do artefato (nunca blobUrl/conteúdo).
    const artifactsList = artifactRows.map((row) => {
      const metadata = row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
      const encoding = typeof metadata.encoding === "string" ? metadata.encoding : null;
      return {
        id: row.id,
        name: row.name,
        type: row.type,
        size: row.size,
        format: typeof metadata.format === "string" ? metadata.format : null,
        path: typeof metadata.path === "string" ? metadata.path : null,
        isBinary: metadata.isBinary === true,
        previewable: isPreviewableArtifactType(row.type, encoding),
        createdAt: row.createdAt,
      };
    });

    return NextResponse.json({
      mission: {
        id: mission.id,
        conversationId: mission.conversationId,
        objective: mission.objective,
        status: mission.status,
        currentState: mission.currentState,
        definitionOfDone: mission.definitionOfDone,
        plan: mission.plan,
        missionGraph: mission.missionGraph,
        graphVersion: mission.graphVersion,
        completedSteps: mission.completedSteps,
        pendingSteps: mission.pendingSteps,
        createdAt: mission.createdAt,
        updatedAt: mission.updatedAt,
      },
      tasks: taskRows,
      executions: executionRows,
      runtimeJobs: jobRows,
      evidence,
      artifacts: artifactsList,
      dod,
      runtimeConsistency,
      telemetry,
      lastUpdated: mission.updatedAt,
    });
  } catch (error) {
    console.error("[missions/:id/overview GET]", error);
    return NextResponse.json({ error: "Falha ao carregar visão operacional" }, { status: 500 });
  }
}
