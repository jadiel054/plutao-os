/**
 * Recuperação de missão: quando a missão está em andamento sem job ativo (ou
 * com job morto/lease expirado), reenfileira a execução para o worker.
 *
 * Limites deliberados:
 *  - NUNCA declara conclusão. A única saída de sucesso aqui é REQUEUED.
 *  - NUNCA altera missão/execution para um status novo inventado: o banco só
 *    tem os status de `executions` (PENDING/RUNNING/PAUSED/INTERRUPTED/
 *    COMPLETED/FAILED/CANCELLED) e de missão de `lib/missions/lifecycle`.
 *  - Quando o reenfileiramento falha, o resultado é `FAILED_RETRYABLE` com
 *    motivo sanitizado — um código de RESULTADO (não um status persistido):
 *    o estado atual fica intacto e a ação pode ser repetida.
 */

import { and, desc, eq } from "drizzle-orm";
import { executions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getOwnedMission } from "@/lib/missions/ownership";
import { ensurePersistedMissionGraph, MissionGraphPersistenceError } from "@/lib/missions/graphPersistence";
import { getMissionGraphSerialOrder } from "@plutao/domain";
import { enqueueMissionExecutionJob, listMissionRuntimeJobs, requeueRuntimeJobForRecovery } from "./durableJobs";
import {
  assessMissionRuntimeConsistency,
  planMissionRecovery,
  type MissionRuntimeConsistency,
} from "./missionRuntimeConsistency";
import { publishRuntimeWorkerWake } from "./workerQueue";
import { createRequestId, recordRuntimeTelemetry } from "@/lib/observability/runtimeTelemetry";
import { sanitizeError } from "@/lib/security/sanitize";

export type MissionRecoveryOutcome =
  | {
      ok: true;
      outcome: "REQUEUED";
      code: "MISSION_REQUEUED";
      action: "requeue_job" | "enqueue";
      missionId: string;
      jobId: string;
      executionId: string | null;
      consistency: MissionRuntimeConsistency;
    }
  | {
      ok: false;
      outcome: "NOT_FOUND" | "NOT_RECOVERABLE" | "NO_ACTION" | "FAILED_RETRYABLE";
      code: string;
      message: string;
      detail?: string;
      consistency: MissionRuntimeConsistency | null;
    };

async function getLatestMissionExecution(missionId: string, userId: string) {
  const rows = await getDb()
    .select({
      id: executions.id,
      status: executions.status,
      updatedAt: executions.updatedAt,
    })
    .from(executions)
    .where(and(eq(executions.missionId, missionId), eq(executions.userId, userId)))
    .orderBy(desc(executions.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/** Diagnóstico somente leitura (usado pela rota de overview e pela recuperação). */
export async function inspectMissionRuntime(missionId: string, userId: string) {
  const mission = await getOwnedMission(missionId, userId);
  if (!mission) return null;
  const [execution, jobs] = await Promise.all([
    getLatestMissionExecution(missionId, userId),
    listMissionRuntimeJobs(missionId, userId, 10),
  ]);
  const consistency = assessMissionRuntimeConsistency({
    missionStatus: mission.status,
    execution,
    jobs,
  });
  return { mission, execution, jobs, consistency };
}

export async function recoverMissionRuntime(
  missionId: string,
  userId: string,
  opts: { requestId?: string | null } = {}
): Promise<MissionRecoveryOutcome> {
  const requestId = createRequestId(opts.requestId);
  let snapshot: Awaited<ReturnType<typeof inspectMissionRuntime>>;
  try {
    snapshot = await inspectMissionRuntime(missionId, userId);
  } catch (error) {
    const detail = sanitizeError(error, "MISSION_RECOVERY_READ_FAILED");
    return {
      ok: false,
      outcome: "FAILED_RETRYABLE",
      code: "MISSION_RECOVERY_FAILED",
      message: "Não foi possível ler o estado da missão agora.",
      detail,
      consistency: null,
    };
  }
  if (!snapshot) {
    return {
      ok: false,
      outcome: "NOT_FOUND",
      code: "MISSION_NOT_FOUND",
      message: "Missão não encontrada ou sem acesso.",
      consistency: null,
    };
  }

  const { mission, execution, consistency } = snapshot;

  if (consistency.state === "TERMINAL") {
    return {
      ok: false,
      outcome: "NO_ACTION",
      code: "MISSION_ALREADY_TERMINAL",
      message: consistency.message,
      consistency,
    };
  }

  const plan = planMissionRecovery(consistency);
  if (plan.action === "none") {
    if (consistency.state === "ACTIVE_JOB") {
      return {
        ok: false,
        outcome: "NO_ACTION",
        code: "MISSION_ALREADY_ACTIVE",
        message: consistency.message,
        consistency,
      };
    }
    if (consistency.state === "NOT_STARTED") {
      return {
        ok: false,
        outcome: "NO_ACTION",
        code: "MISSION_NOT_STARTED",
        message: consistency.message,
        consistency,
      };
    }
    return {
      ok: false,
      outcome: "NOT_RECOVERABLE",
      code: "MISSION_NOT_RECOVERABLE",
      message: consistency.message,
      consistency,
    };
  }

  try {
    if (plan.action === "requeue_job") {
      const job = await requeueRuntimeJobForRecovery(plan.jobId, userId, plan.reason);
      if (!job) {
        return {
          ok: false,
          outcome: "FAILED_RETRYABLE",
          code: "MISSION_RECOVERY_FAILED",
          message: "O job não pôde ser reenfileirado (estado mudou durante a recuperação).",
          detail: "JOB_REQUEUE_REJECTED",
          consistency,
        };
      }
      await publishRuntimeWorkerWake("mission_enqueued").catch(() => null);
      await recordRuntimeTelemetry({
        userId,
        requestId,
        missionId,
        executionId: job.executionId ?? execution?.id ?? null,
        jobId: job.id,
        status: "requeued",
        errorType: "MISSION_RECOVERY_REQUEUE",
        metadata: { source: "missions/recover", state: consistency.state, action: "requeue_job" },
      });
      return {
        ok: true,
        outcome: "REQUEUED",
        code: "MISSION_REQUEUED",
        action: "requeue_job",
        missionId,
        jobId: job.id,
        executionId: job.executionId ?? execution?.id ?? null,
        consistency,
      };
    }

    // action === "enqueue": cria/reaproveita execution e enfileira um job novo.
    const graph = await ensurePersistedMissionGraph(missionId, userId);
    const serialOrder = getMissionGraphSerialOrder(graph);
    if (!serialOrder) {
      return {
        ok: false,
        outcome: "NOT_RECOVERABLE",
        code: "MISSION_GRAPH_SERIAL_LIMIT",
        message: "O grafo da missão excede o limite do worker serial; reenfileirar não é possível.",
        consistency,
      };
    }
    const queued = await enqueueMissionExecutionJob({
      missionId,
      userId,
      currentTaskId: null,
      conversationId: mission.conversationId ?? null,
      maxAttempts: 10 + serialOrder.length * 4,
      requestId,
    });
    // O wake mission_enqueued é publicado dentro de
    // enqueueMissionExecutionJob (wakePendingJob).
    await recordRuntimeTelemetry({
      userId,
      requestId,
      missionId,
      executionId: queued.execution.id,
      jobId: queued.job.id,
      status: "queued",
      errorType: "MISSION_RECOVERY_ENQUEUE",
      metadata: {
        source: "missions/recover",
        state: consistency.state,
        action: "enqueue",
        created: queued.created,
      },
    });
    return {
      ok: true,
      outcome: "REQUEUED",
      code: "MISSION_REQUEUED",
      action: "enqueue",
      missionId,
      jobId: queued.job.id,
      executionId: queued.execution.id,
      consistency,
    };
  } catch (error) {
    const detail = sanitizeError(error, "MISSION_RECOVERY_FAILED");
    const notRecoverable = error instanceof MissionGraphPersistenceError;
    await recordRuntimeTelemetry({
      userId,
      requestId,
      missionId,
      executionId: execution?.id ?? null,
      jobId: consistency.jobId,
      status: "failed",
      errorType: notRecoverable ? "MISSION_GRAPH_PERSISTENCE_FAILED" : "MISSION_RECOVERY_FAILED",
      error: detail,
      metadata: { source: "missions/recover", state: consistency.state, action: plan.action },
    });
    if (notRecoverable) {
      return {
        ok: false,
        outcome: "NOT_RECOVERABLE",
        code: "MISSION_NOT_RECOVERABLE",
        message: "O grafo da missão não pôde ser persistido; reenfileirar não é possível.",
        detail,
        consistency,
      };
    }
    return {
      ok: false,
      outcome: "FAILED_RETRYABLE",
      code: "MISSION_RECOVERY_FAILED",
      message: "Não foi possível reenfileirar a missão agora.",
      detail,
      consistency,
    };
  }
}
