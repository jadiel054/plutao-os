import { NextRequest, NextResponse } from "next/server";
import { getOwnedConversation, getOwnedMission, getOwnedTaskInMission } from "@/lib/missions/ownership";
import { isMissionStatus, TERMINAL_STATUSES } from "@/lib/missions/lifecycle";
import { runAutonomousMissionServer } from "@/lib/cockpit/runAutonomousMissionServer";
import {
  RUNTIME_JOB_CONTINUATION_DELAY_MS,
  claimNextRuntimeJob,
  completeRuntimeJob,
  continueRuntimeJob,
  parseRuntimeJobPayload,
  reconcileRuntimeJobStates,
  recoverStuckRuntimeJobs,
  releaseResolvedApprovalJobs,
  renewRuntimeJobLease,
  waitRuntimeJobForApproval,
  resolveRuntimeJobOutcome,
  retryRuntimeJob,
  releaseAbortedRuntimeJob,
} from "@/lib/runtime/durableJobs";
import {
  completeExecution,
  getOwnedExecution,
  resumeExecution,
} from "@/lib/runtime/service";
import { createRequestId, recordRuntimeTelemetry } from "@/lib/observability/runtimeTelemetry";
import { sanitizeError } from "@/lib/security/sanitize";
import { getMissionGraphSerialOrder } from "@plutao/domain";
import { ensurePersistedMissionGraph } from "@/lib/missions/graphPersistence";
import { publishRuntimeWorkerWake } from "@/lib/runtime/workerQueue";
import { CHAT_BUILD_JOB_KIND } from "@/lib/chat/buildJobs";
import { processChatBuildJob } from "@/lib/chat/chatBuildJobRunner";
import { persistBotMissionReport } from "@/lib/bots/report";
import { materializeDueBotSchedules } from "@/lib/bots/botScheduleMaterializer";

export const runtime = "nodejs";
export const maxDuration = 300;
const MAX_JOBS_PER_INVOCATION = 8;
const WORKER_TIME_BUDGET_MS = 260_000; // maxDuration = 300s com ~40s de margem

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.get("authorization") === `Bearer ${secret}`);
}

async function recordReconciliation(repaired: Array<{ jobId: string; executionId: string; from: string; to: string }>) {
  for (const item of repaired) {
    console.warn("[runtime-worker] state divergence reconciled", item);
    await recordRuntimeTelemetry({
      type: "runtime.reconciliation",
      jobId: item.jobId,
      executionId: item.executionId,
      status: "reconciled",
      errorType: "JOB_EXECUTION_STATE_DIVERGENCE",
      error: `${item.from}->${item.to}`,
      metadata: { worker: true, from: item.from, to: item.to },
    });
  }
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const startedAt = Date.now();
  const processed: Array<Record<string, unknown>> = [];
  // Locks reclamados nesta invocation; liberados no finally se a execução
  // abortar entre o claim e a conclusão (evita job preso em RUNNING até o
  // lease expirar).
  const heldLocks: Array<{ id: string; lockToken: string }> = [];

  // Reconciliação e recuperação são best-effort: uma falha de leitura não pode
  // impedir o dreno de jobs saudáveis nesta invocation.
  let repaired: Array<{ jobId: string; executionId: string; from: string; to: string }> = [];
  try {
    repaired = await reconcileRuntimeJobStates();
    await recordReconciliation(repaired);
  } catch (error) {
    console.error(
      "[runtime-worker] reconciliation failed:",
      error instanceof Error ? error.message : "unknown"
    );
  }
  await releaseResolvedApprovalJobs().catch((error) => {
    console.error(
      "[runtime-worker] approval release failed:",
      error instanceof Error ? error.message : "unknown"
    );
    return [];
  });
  // Mesma recuperação usada pelo "Processar fila agora" do Cockpit: leases
  // expirados voltam a PENDING (ou FAILED quando o teto de tentativas acabou).
  const recovery = await recoverStuckRuntimeJobs().catch((error) => {
    console.error(
      "[runtime-worker] stuck-job recovery failed:",
      error instanceof Error ? error.message : "unknown"
    );
    return null;
  });

  // Agenda por bot (Frente B): materializa slots devidos (07/13/19
  // America/Sao_Paulo configurável, teto 3/dia/bot) como missões na
  // mesma fila durável, deduplicadas pela idempotencyKey do slot.
  // Best-effort: falha aqui nunca impede o dreno de jobs saudáveis.
  const scheduled = await materializeDueBotSchedules().catch((error) => {
    console.error(
      "[runtime-worker] bot schedule materialization failed:",
      error instanceof Error ? error.message : "unknown"
    );
    return null;
  });

  let processedJobs = 0;
  let drainContinuation = false;

  try {
  while (processedJobs < MAX_JOBS_PER_INVOCATION) {
    // Orçamento de tempo: mantém ~40s de margem sobre maxDuration (300s).
    if (Date.now() - startedAt >= WORKER_TIME_BUDGET_MS) break;
    if (drainContinuation) {
      // Respeita o delay de continuação para que o claim (available_at <= now)
      // encontre o job re-enfileirado na mesma invocation.
      await new Promise((resolve) => setTimeout(resolve, RUNTIME_JOB_CONTINUATION_DELAY_MS + 100));
    }
    drainContinuation = false;

    const job = await claimNextRuntimeJob();
    if (!job) break;

    processedJobs += 1;
    if (job.lockToken) heldLocks.push({ id: job.id, lockToken: job.lockToken });

    const payload = parseRuntimeJobPayload(job.payload);
    const requestId = createRequestId(payload.requestId);
    const jobStartedAt = Date.now();
    await recordRuntimeTelemetry({
      userId: job.userId,
      requestId,
      missionId: job.missionId,
      executionId: job.executionId,
      jobId: job.id,
      status: "started",
      attempt: job.attempts,
      metadata: { worker: true, jobStatus: "RUNNING" },
    });

    try {
      // Execução durável da CRIAÇÃO NO CHAT (kind "chat_build"): não existe
      // missão nem execution do Cockpit neste caminho. O estado do build é
      // checkpoint no payload do job; "continuing" re-enfileira com retomada
      // automática; conclusão exige status terminal do fluxo de criação.
      if (job.kind === CHAT_BUILD_JOB_KIND) {
        // Runner compartilhado (mesmo caminho do processamento manual da fila):
        // parse fail-closed, ownership, modelo, runChatBuildFlow com heartbeat,
        // checkpoint no payload e conclusão SUCCEEDED.
        const buildBudgetMs = Math.max(30_000, WORKER_TIME_BUDGET_MS - (Date.now() - startedAt) - 20_000);
        const run = await processChatBuildJob({
          jobId: job.id,
          userId: job.userId,
          payload: job.payload,
          lockToken: job.lockToken ?? "",
          budgetMs: buildBudgetMs,
          maxIterations: 12,
        });
        if (run.requeuedPending) {
          await publishRuntimeWorkerWake("graph_continued", { delaySeconds: 0 });
          drainContinuation = true;
        }
        if (run.done) {
          await recordRuntimeTelemetry({
            userId: job.userId,
            requestId,
            missionId: null,
            executionId: null,
            jobId: job.id,
            status: "succeeded",
            attempt: job.attempts,
            durationMs: Date.now() - jobStartedAt,
            metadata: { worker: true, kind: "chat_build", buildStatus: run.buildStatus ?? "completed", artifactsPersisted: run.artifactsPersisted ?? 0 },
          });
        }
        processed.push({ id: job.id, status: run.status, kind: "chat_build", note: run.note });
        continue;
      }

      let graphContinuation = false;
      let waitingApproval = false;
      // Jobs de missão exigem missão+execution (chat_build já seguiu outro
      // caminho acima); estreita os tipos nullable da migration 0035.
      if (!job.missionId || !job.executionId) throw new Error("MISSION_EXECUTION_FIELDS_REQUIRED");
      const missionId: string = job.missionId;
      const executionId: string = job.executionId;
      if (payload.currentTaskId && !(await getOwnedTaskInMission(payload.currentTaskId, missionId, job.userId))) {
        throw new Error("TASK_NOT_FOUND_IN_MISSION");
      }
      if (payload.conversationId && !(await getOwnedConversation(payload.conversationId, job.userId))) {
        throw new Error("CONVERSATION_NOT_FOUND");
      }

      let execution = await getOwnedExecution(job.executionId, job.userId);
      if (!execution) throw new Error("EXECUTION_NOT_FOUND");

      const mission = await getOwnedMission(missionId, job.userId);
      if (!mission) throw new Error("MISSION_NOT_FOUND");

      // Uma missão cancelada/terminal não deve reanimar uma execution PENDING.
      const missionStatus = String(mission.status).toUpperCase();
      if (isMissionStatus(missionStatus) && TERMINAL_STATUSES.has(missionStatus)) {
        if (!["COMPLETED", "FAILED", "CANCELLED"].includes(String(execution.status))) {
          const cancelled = await completeExecution(
            execution.id,
            job.userId,
            "CANCELLED",
            "MISSION_ALREADY_TERMINAL"
          );
          execution = cancelled.execution ?? execution;
        }
      } else {
        const missionGraph = await ensurePersistedMissionGraph(missionId, job.userId);
        if (!getMissionGraphSerialOrder(missionGraph)) {
          throw new Error("MISSION_GRAPH_SERIAL_LIMIT");
        }
        if (["PENDING", "PAUSED", "INTERRUPTED"].includes(String(execution.status))) {
          const resumed = await resumeExecution(execution.id, job.userId);
          if ("error" in resumed || !resumed.execution) {
            throw new Error(resumed.error ?? "EXECUTION_RESUME_FAILED");
          }
          execution = resumed.execution;
        }

        if (["RUNNING"].includes(String(execution.status))) {
          const runResult = await runAutonomousMissionServer({
            missionId: missionId,
            userId: job.userId,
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

      const finalExecution = await getOwnedExecution(executionId, job.userId);
      const finalMission = await getOwnedMission(missionId, job.userId);

      if (waitingApproval) {
        const waiting = await waitRuntimeJobForApproval(job.id, job.lockToken ?? "");
        if (!waiting) {
          const continued = await continueRuntimeJob(job.id, job.lockToken ?? "");
          if (continued?.status === "PENDING") {
            await publishRuntimeWorkerWake("graph_continued", { delaySeconds: 0 });
            drainContinuation = true;
          }
          processed.push({ id: job.id, status: continued?.status ?? "PENDING", executionStatus: finalExecution?.status });
          continue;
        }
        processed.push({ id: job.id, status: waiting.status, executionStatus: finalExecution?.status });
        await recordRuntimeTelemetry({
          userId: job.userId,
          requestId,
          missionId: job.missionId,
          executionId: job.executionId,
          jobId: job.id,
          status: "queued",
          attempt: job.attempts,
          durationMs: Date.now() - jobStartedAt,
          errorType: "WAITING_APPROVAL",
          metadata: { worker: true, executionStatus: finalExecution?.status ?? null, missionStatus: finalMission?.status ?? null },
        });
        // A-05: segue para o próximo job do lote em vez de abortar o dreno.
        // O job atual já está em WAITING_APPROVAL e não será reclamado até a
        // liberação do gate, portanto continuar não causa reexecução.
        continue;
      }

      const outcome = resolveRuntimeJobOutcome(null, finalExecution?.status, finalMission?.status);

      // Relatório final operacional do bot: garantido pelo worker após outcome
      // terminal (sucesso OU falha). Idempotente; nunca derruba o worker.
      if (job.missionId && (outcome.action === "succeed" || outcome.action === "cancel" || outcome.action === "fail")) {
        try {
          await persistBotMissionReport({
            userId: job.userId,
            missionId: job.missionId,
            executionId: job.executionId ?? null,
            note: outcome.action === "fail" ? outcome.reason : null,
          });
        } catch (reportError) {
          console.error("[runtime-worker] relatório de bot falhou (não bloqueia)", reportError);
        }
      }

      if (outcome.action === "succeed") {
        const completed = await completeRuntimeJob(job.id, job.lockToken ?? "", "SUCCEEDED");
        const processedStatus = completed?.status ?? "SUCCEEDED";
        await recordRuntimeTelemetry({
          userId: job.userId,
          requestId,
          missionId: job.missionId,
          executionId: job.executionId,
          jobId: job.id,
          status: "succeeded",
          attempt: job.attempts,
          durationMs: Date.now() - jobStartedAt,
          metadata: { worker: true, executionStatus: finalExecution?.status ?? null },
        });
        processed.push({ id: job.id, status: processedStatus, executionStatus: finalExecution?.status });
      } else if (outcome.action === "cancel") {
        const cancelled = await completeRuntimeJob(job.id, job.lockToken ?? "", "CANCELLED", outcome.reason);
        processed.push({ id: job.id, status: cancelled?.status ?? "CANCELLED", executionStatus: finalExecution?.status });
        await recordRuntimeTelemetry({
          userId: job.userId,
          requestId,
          missionId: job.missionId,
          executionId: job.executionId,
          jobId: job.id,
          status: "cancelled",
          attempt: job.attempts,
          durationMs: Date.now() - jobStartedAt,
          errorType: outcome.reason,
          metadata: { worker: true, executionStatus: finalExecution?.status ?? null },
        });
      } else if (outcome.action === "fail") {
        const failed = await completeRuntimeJob(job.id, job.lockToken ?? "", "FAILED", outcome.reason);
        processed.push({ id: job.id, status: failed?.status ?? "FAILED", executionStatus: finalExecution?.status });
        await recordRuntimeTelemetry({
          userId: job.userId,
          requestId,
          missionId: job.missionId,
          executionId: job.executionId,
          jobId: job.id,
          status: "failed",
          attempt: job.attempts,
          durationMs: Date.now() - jobStartedAt,
          errorType: outcome.reason,
          metadata: { worker: true, executionStatus: finalExecution?.status ?? null, missionStatus: finalMission?.status ?? null },
        });
      } else {
        const retry = graphContinuation
          ? await continueRuntimeJob(job.id, job.lockToken ?? "")
          : await retryRuntimeJob(job.id, job.lockToken ?? "", outcome.reason);
        const retryStatus = String(retry?.status ?? "PENDING");
        if (retry?.status === "PENDING") {
          await publishRuntimeWorkerWake(
            graphContinuation ? "graph_continued" : "job_retry",
            { delaySeconds: graphContinuation ? 0 : 30 }
          );
        }
        if (graphContinuation && retry?.status === "PENDING") {
          drainContinuation = true;
        }
        await recordRuntimeTelemetry({
          userId: job.userId,
          requestId,
          missionId: job.missionId,
          executionId: job.executionId,
          jobId: job.id,
          status: retryStatus === "FAILED" ? "failed" : "requeued",
          attempt: job.attempts,
          durationMs: Date.now() - jobStartedAt,
          errorType: outcome.reason,
          error: outcome.reason,
          metadata: { worker: true, executionStatus: finalExecution?.status ?? null, graphContinuation },
        });
        processed.push({
          id: job.id,
          status: retryStatus === "FAILED" ? "FAILED" : graphContinuation ? "CONTINUED" : "REQUEUED",
          executionStatus: finalExecution?.status,
          error: outcome.reason,
        });
      }
    } catch (error) {
      const message = sanitizeError(error, "WORKER_EXCEPTION");
      const finalExecution = job.executionId
        ? await getOwnedExecution(job.executionId, job.userId).catch(() => null)
        : null;
      const finalMission = job.missionId
        ? await getOwnedMission(job.missionId, job.userId).catch(() => null)
        : null;
      const outcome = resolveRuntimeJobOutcome({ error: message }, finalExecution?.status, finalMission?.status);
      // Relatório garantido também no caminho de exceção (outcome terminal).
      if (
        job.missionId &&
        (outcome.action === "succeed" || outcome.action === "cancel" || outcome.action === "fail")
      ) {
        try {
          await persistBotMissionReport({
            userId: job.userId,
            missionId: job.missionId,
            executionId: job.executionId ?? null,
            note: message,
          });
        } catch (reportError) {
          console.error("[runtime-worker] relatório de bot falhou (catch path)", reportError);
        }
      }
      if (outcome.action === "cancel") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "CANCELLED", outcome.reason);
      } else if (outcome.action === "fail") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "FAILED", outcome.reason);
      } else if (outcome.action === "succeed") {
        await completeRuntimeJob(job.id, job.lockToken ?? "", "SUCCEEDED");
      } else {
        const retry = await retryRuntimeJob(
          job.id,
          job.lockToken ?? "",
          outcome.reason === "EXECUTION_NOT_TERMINAL" ? message : outcome.reason
        );
        if (retry?.status === "PENDING") {
          await publishRuntimeWorkerWake("job_retry", { delaySeconds: 30 });
        }
      }
      await recordRuntimeTelemetry({
        userId: job.userId,
        requestId,
        missionId: job.missionId,
        executionId: job.executionId,
        jobId: job.id,
        status: outcome.action === "cancel" ? "cancelled" : "failed",
        attempt: job.attempts,
        durationMs: Date.now() - jobStartedAt,
        errorType: outcome.reason,
        error: message,
        metadata: { worker: true, executionStatus: finalExecution?.status ?? null },
      });
      processed.push({
        id: job.id,
        status:
          outcome.action === "cancel"
            ? "CANCELLED"
            : outcome.action === "fail"
              ? "FAILED"
              : outcome.action === "succeed"
                ? "SUCCEEDED"
                : "REQUEUED",
        error: "WORKER_EXCEPTION",
      });
    }
  }
  } finally {
    // Recuperação de abort: se esta invocation morrer entre o claim e a
    // conclusão, devolve os locks. retryRuntimeJob é no-op seguro para jobs
    // já terminais ou re-enfileirados (exige RUNNING + mesmo lockToken).
    for (const held of heldLocks) {
      await releaseAbortedRuntimeJob(held.id, held.lockToken).catch(() => null);
    }
  }
  return NextResponse.json({
    ok: true,
    reconciled: repaired.length,
    recovery: recovery
      ? {
          recovered: recovery.recovered.length,
          failed: recovery.failed.length,
          stalePending: recovery.stalePending,
        }
      : null,
    scheduled: scheduled
      ? {
          checked: scheduled.checked,
          created: scheduled.created.length,
          deduplicated: scheduled.deduplicated.length,
          skipped: scheduled.skipped,
        }
      : null,
    processed,
    durationMs: Date.now() - startedAt,
  });
}

export async function GET(req: NextRequest) {
  return POST(req);
}
