/**
 * Process durable runtime jobs owned by a single user (Cockpit "Processar fila agora").
 * Reuses the same mission execution path as the cron worker, scoped by userId.
 */

import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { runtimeJobs } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getOwnedConversation, getOwnedMission, getOwnedTaskInMission } from "@/lib/missions/ownership";
import { isMissionStatus, TERMINAL_STATUSES } from "@/lib/missions/lifecycle";
import { runAutonomousMissionServer } from "@/lib/cockpit/runAutonomousMissionServer";
import {
  completeRuntimeJob,
  continueRuntimeJob,
  parseRuntimeJobPayload,
  releaseResolvedApprovalJobs,
  renewRuntimeJobLease,
  resolveRuntimeJobOutcome,
  retryRuntimeJob,
  releaseAbortedRuntimeJob,
  waitRuntimeJobForApproval,
  RUNTIME_JOB_LEASE_MS,
} from "@/lib/runtime/durableJobs";
import {
  completeExecution,
  getOwnedExecution,
  resumeExecution,
} from "@/lib/runtime/service";
import { ensurePersistedMissionGraph } from "@/lib/missions/graphPersistence";
import { getMissionGraphSerialOrder } from "@plutao/domain";
import { sanitizeError } from "@/lib/security/sanitize";
import { CHAT_BUILD_JOB_KIND } from "@/lib/chat/buildJobs";
import { processChatBuildJob } from "@/lib/chat/chatBuildJobRunner";

async function claimNextJobForUser(userId: string) {
  const db = getDb();
  const now = new Date();
  const staleBefore = new Date(now.getTime() - RUNTIME_JOB_LEASE_MS);
  const lockToken = randomUUID();
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: "RUNNING",
      lockedAt: now,
      lockToken,
      attempts: sql`${runtimeJobs.attempts} + 1`,
      updatedAt: now,
    })
    .where(sql`${runtimeJobs.id} = (
      SELECT id
      FROM runtime_jobs
      WHERE user_id = ${userId}
        AND attempts < max_attempts
        AND (
          (status = 'PENDING' AND available_at <= ${now})
          OR (status = 'RUNNING' AND locked_at < ${staleBefore})
        )
      ORDER BY available_at ASC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )`)
    .returning();
  return job ?? null;
}

async function releaseUserApprovalJobs(userId: string) {
  const db = getDb();
  const rows = await db
    .select({ id: runtimeJobs.id })
    .from(runtimeJobs)
    .where(
      and(
        eq(runtimeJobs.userId, userId),
        eq(runtimeJobs.status, "WAITING_APPROVAL"),
        sql`NOT EXISTS (
          SELECT 1 FROM write_gates
          WHERE write_gates.execution_id = ${runtimeJobs.executionId}
            AND write_gates.user_id = ${runtimeJobs.userId}
            AND write_gates.status IN ('pending', 'approved', 'executing')
        )`
      )
    )
    .limit(20);

  let released = 0;
  for (const row of rows) {
    const [updated] = await db
      .update(runtimeJobs)
      .set({
        status: "PENDING",
        availableAt: new Date(),
        lastError: null,
        lockedAt: null,
        lockToken: null,
        completedAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(runtimeJobs.id, row.id), eq(runtimeJobs.status, "WAITING_APPROVAL")))
      .returning({ id: runtimeJobs.id });
    if (updated) released += 1;
  }
  return released;
}

/** Mesma janela segura do worker cron (Vercel Pro maxDuration 300s). */
const WORKER_TIME_BUDGET_MS = 260_000;

export async function processUserRuntimeJobs(userId: string, maxJobs = 8) {
  const processed: Array<Record<string, unknown>> = [];
  const startedAt = Date.now();
  const releasedApprovals = await releaseUserApprovalJobs(userId);
  // Locks reclamados nesta invocation; liberados no finally se a execução
  // abortar entre o claim e a conclusão.
  const heldLocks: Array<{ id: string; lockToken: string }> = [];
  // Also run global release for gates this user resolved (safe no-op for others)
  await releaseResolvedApprovalJobs(20).catch(() => null);

  try {
  for (let i = 0; i < maxJobs; i += 1) {
    // Orçamento de parede: para de reivindicar novos jobs perto do teto da plataforma.
    if (Date.now() - startedAt > WORKER_TIME_BUDGET_MS) break;
    const job = await claimNextJobForUser(userId);
    if (!job) break;
    if (job.lockToken) heldLocks.push({ id: job.id, lockToken: job.lockToken });

    const payload = parseRuntimeJobPayload(job.payload);

    try {
      let graphContinuation = false;
      let waitingApproval = false;

      // Criação no Chat (kind "chat_build"): missionId/executionId são nulos
      // por design (migration 0035). Delega ao runner compartilhado em vez de
      // falhar com MISSION_EXECUTION_FIELDS_REQUIRED (que queimava tentativas
      // até FAILED no processamento manual da fila).
      if (job.kind === CHAT_BUILD_JOB_KIND) {
        const budgetLeft = Math.max(30_000, WORKER_TIME_BUDGET_MS - (Date.now() - startedAt) - 20_000);
        const run = await processChatBuildJob({
          jobId: job.id,
          userId,
          payload: job.payload,
          lockToken: job.lockToken ?? "",
          budgetMs: budgetLeft,
          maxIterations: 12,
        });
        processed.push({ id: job.id, status: run.status, kind: "chat_build", note: run.note });
        continue;
      }

      // Estreita os tipos nullable da migration 0035 (jobs de missão sempre
      // têm missão e execution; chat_build segue outro caminho).
      if (!job.missionId || !job.executionId) throw new Error("MISSION_EXECUTION_FIELDS_REQUIRED");
      const missionId: string = job.missionId;
      const executionId: string = job.executionId;

      if (payload.currentTaskId && !(await getOwnedTaskInMission(payload.currentTaskId, missionId, userId))) {
        throw new Error("TASK_NOT_FOUND_IN_MISSION");
      }
      if (payload.conversationId && !(await getOwnedConversation(payload.conversationId, userId))) {
        throw new Error("CONVERSATION_NOT_FOUND");
      }

      let execution = await getOwnedExecution(executionId, userId);
      if (!execution) throw new Error("EXECUTION_NOT_FOUND");

      const mission = await getOwnedMission(missionId, userId);
      if (!mission) throw new Error("MISSION_NOT_FOUND");

      const missionStatus = String(mission.status).toUpperCase();
      if (isMissionStatus(missionStatus) && TERMINAL_STATUSES.has(missionStatus)) {
        if (!["COMPLETED", "FAILED", "CANCELLED"].includes(String(execution.status))) {
          const cancelled = await completeExecution(
            execution.id,
            userId,
            "CANCELLED",
            "MISSION_ALREADY_TERMINAL"
          );
          execution = cancelled.execution ?? execution;
        }
      } else {
        const missionGraph = await ensurePersistedMissionGraph(missionId, userId);
        if (!getMissionGraphSerialOrder(missionGraph)) {
          throw new Error("MISSION_GRAPH_SERIAL_LIMIT");
        }
        if (["PENDING", "PAUSED", "INTERRUPTED"].includes(String(execution.status))) {
          const resumed = await resumeExecution(execution.id, userId);
          if ("error" in resumed || !resumed.execution) {
            throw new Error(resumed.error ?? "EXECUTION_RESUME_FAILED");
          }
          execution = resumed.execution;
        }

        if (["RUNNING"].includes(String(execution.status))) {
          const runResult = await runAutonomousMissionServer({
            missionId: missionId,
            userId,
            executionId: executionId,
            currentTaskId: payload.currentTaskId ?? null,
            maxIterations: payload.maxIterations,
            missionGraph,
            conversationId: payload.conversationId ?? null,
            heartbeat: async () => {
              const renewed = await renewRuntimeJobLease(job.id, job.lockToken ?? "");
              return Boolean(renewed);
            },
          });
          graphContinuation = runResult.continuation === true;
          waitingApproval = runResult.waitingApproval === true;
        }
      }

      const finalExecution = await getOwnedExecution(executionId, userId);
      const finalMission = await getOwnedMission(missionId, userId);

      if (waitingApproval) {
        const waiting = await waitRuntimeJobForApproval(job.id, job.lockToken ?? "");
        if (!waiting) {
          const continued = await continueRuntimeJob(job.id, job.lockToken ?? "");
          processed.push({ id: job.id, status: continued?.status ?? "PENDING", executionStatus: finalExecution?.status });
          continue;
        }
        processed.push({
          id: job.id,
          status: waiting.status,
          executionStatus: finalExecution?.status,
        });
        continue;
      }

      const outcome = resolveRuntimeJobOutcome(null, finalExecution?.status, finalMission?.status);

      if (outcome.action === "succeed") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "SUCCEEDED");
        processed.push({ id: job.id, status: "SUCCEEDED", executionStatus: finalExecution?.status });
      } else if (outcome.action === "cancel") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "CANCELLED", outcome.reason);
        processed.push({ id: job.id, status: "CANCELLED", executionStatus: finalExecution?.status });
      } else if (outcome.action === "fail") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "FAILED", outcome.reason);
        processed.push({ id: job.id, status: "FAILED", executionStatus: finalExecution?.status });
      } else {
        const retry = graphContinuation
          ? await continueRuntimeJob(job.id, job.lockToken ?? "")
          : await retryRuntimeJob(job.id, job.lockToken ?? "", outcome.reason);
        processed.push({
          id: job.id,
          status: graphContinuation ? "CONTINUED" : retry?.status ?? "REQUEUED",
          executionStatus: finalExecution?.status,
          error: outcome.reason,
        });
      }
    } catch (error) {
      const message = sanitizeError(error, "WORKER_EXCEPTION");
      const finalExecution = job.executionId ? await getOwnedExecution(job.executionId, userId).catch(() => null) : null;
      const finalMission = job.missionId ? await getOwnedMission(job.missionId, userId).catch(() => null) : null;
      const outcome = resolveRuntimeJobOutcome({ error: message }, finalExecution?.status, finalMission?.status);
      if (outcome.action === "cancel") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "CANCELLED", outcome.reason);
      } else if (outcome.action === "fail") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "FAILED", outcome.reason);
      } else if (outcome.action === "succeed") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "SUCCEEDED");
      } else {
        await retryRuntimeJob(job.id, job.lockToken ?? "", message);
      }
      processed.push({ id: job.id, status: "ERROR", error: message });
    }
  }

  } finally {
    // Recuperação de abort: devolve locks de jobs que continuarem RUNNING com
    // o token desta invocation (no-op para jobs terminais/re-enfileirados).
    for (const held of heldLocks) {
      await releaseAbortedRuntimeJob(held.id, held.lockToken).catch(() => null);
    }
  }
  return { processed, releasedApprovals };
}
