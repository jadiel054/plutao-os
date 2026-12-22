/**
 * Runner compartilhado do job durável "chat_build" (criação no Chat).
 *
 * Usado pelo worker cron (api/cron/runtime-worker) e pelo processamento da
 * fila do próprio usuário (processUserJobs / Cockpit). Antes desta extração,
 * o processamento manual da fila falhava todo job chat_build com
 * MISSION_EXECUTION_FIELDS_REQUIRED (missionId/executionId são nulos por
 * design na migration 0035), queimando tentativas até FAILED — este runner
 * elimina essa divergência entre os dois caminhos de worker.
 *
 * Fail-closed: payload inválido, contexto vazio, conversa sem dono e modelo
 * não configurado lançam erro (o chamador decide retry/FAILED).
 */

import {
  parseChatBuildJobPayload,
  resolveChatBuildRunContext,
  updateChatBuildJobState,
  waitChatBuildJobForApproval,
} from "@/lib/chat/buildJobs";
import { persistAssistantMessage } from "@/lib/chat/persistChatMessages";
import { runChatBuildFlow } from "@/lib/chat/buildRunner";
import {
  completeRuntimeJob,
  continueRuntimeJob,
  renewRuntimeJobLease,
} from "@/lib/runtime/durableJobs";
import { getOwnedConversation } from "@/lib/missions/ownership";
import { getModelConfig } from "@/lib/runtime/model/config";
import { resolveUserCloudModelConfig } from "@/lib/runtime/model/resolveUserConfig";
import { emitObservation } from "@/lib/events/appendConversationEvent";

export type ChatBuildJobRunResult = {
  done: boolean;
  status: string;
  note: string;
  buildStatus?: string;
  artifactsPersisted?: number;
  requeuedPending: boolean;
};

export async function processChatBuildJob(opts: {
  jobId: string;
  userId: string;
  payload: unknown;
  lockToken: string;
  budgetMs: number;
  maxIterations?: number;
}): Promise<ChatBuildJobRunResult> {
  const cbPayload = parseChatBuildJobPayload(opts.payload);
  if (!cbPayload) throw new Error("CHAT_BUILD_JOB_PAYLOAD_INVALID");
  // Fail-closed: sem pedido original E sem checkpoint não há o que executar.
  const runContext = resolveChatBuildRunContext(cbPayload);
  if (!runContext) throw new Error("CHAT_BUILD_CONTEXT_EMPTY");
  if (!(await getOwnedConversation(cbPayload.conversationId, opts.userId))) {
    throw new Error("CONVERSATION_NOT_FOUND");
  }
  // PR-3: job durável usa a primária do usuário (preferência >
  // global), igual ao pedido que o enfileirou — não só a global.
  const userResolution = await resolveUserCloudModelConfig(opts.userId).catch(() => null);
  const modelConfig =
    (userResolution?.ok ? userResolution.config : null) ?? getModelConfig();
  if (!modelConfig) throw new Error("MODEL_NOT_CONFIGURED");

  const run = await runChatBuildFlow({
    userId: opts.userId,
    conversationId: cbPayload.conversationId,
    userText: runContext.userText,
    planText: runContext.planText ?? undefined,
    history: [],
    modelConfig,
    initialState: cbPayload.buildState,
    budgetMs: Math.max(30_000, Math.floor(opts.budgetMs)),
    maxIterations: opts.maxIterations ?? 12,
    onHeartbeat: async () => {
      const renewed = await renewRuntimeJobLease(opts.jobId, opts.lockToken);
      return Boolean(renewed);
    },
  });

  if (!run.executed) {
    if (run.reason === "build_already_running") {
      // Lock por conversa segurado por outra instância: volta para a fila.
      const requeued = await continueRuntimeJob(opts.jobId, opts.lockToken);
      return {
        done: false,
        status: requeued?.status ?? "PENDING",
        note: "build_already_running",
        requeuedPending: requeued?.status === "PENDING",
      };
    }
    throw new Error("CHAT_BUILD_MODEL_FAILED");
  }

  if (run.status === "continuing" && run.continuationState) {
    await updateChatBuildJobState(opts.jobId, { ...cbPayload, buildState: run.continuationState });
    const continued = await continueRuntimeJob(opts.jobId, opts.lockToken);
    try {
      await emitObservation({
        conversationId: cbPayload.conversationId,
        tool: "chat_build",
        ok: true,
        outputOrError:
          "Criação em andamento (execução durável): " + run.iterations + " etapa(s) acumulada(s), " +
          (run.artifactsPersisted ?? 0) + " arquivo(s) entregue(s) como artifacts. A execução continua automaticamente.",
        source: "chat_build",
      });
    } catch {
      /* eventos são best-effort */
    }
    return {
      done: false,
      status: continued?.status ?? "PENDING",
      note: "continuing",
      requeuedPending: continued?.status === "PENDING",
      artifactsPersisted: run.artifactsPersisted ?? 0,
    };
  }

  // F1: escrita externa aguardando card — checkpoint salvo, job espera a
  // decisão; aprovar/rejeitar retoma com o resultado real no contexto.
  if (run.status === "waiting_approval" && run.continuationState) {
    await updateChatBuildJobState(opts.jobId, { ...cbPayload, buildState: run.continuationState });
    const waiting = await waitChatBuildJobForApproval(opts.jobId, opts.lockToken);
    await persistAssistantMessage(cbPayload.conversationId, run.finalText, {
      source: "chat_build_waiting_approval",
    });
    return {
      done: false,
      status: waiting?.status ?? "WAITING_APPROVAL",
      note: "waiting_approval",
      buildStatus: run.status,
      artifactsPersisted: run.artifactsPersisted ?? 0,
      requeuedPending: false,
    };
  }

  // Pausa por controle humano NÃO é sucesso: o job volta para a fila
  // (PENDING) e pode ser retomado — antes era encerrado como SUCCEEDED.
  if (run.status === "paused_for_human") {
    const continued = await continueRuntimeJob(opts.jobId, opts.lockToken);
    return {
      done: false,
      status: continued?.status ?? "PENDING",
      note: "paused_for_human",
      buildStatus: run.status,
      artifactsPersisted: run.artifactsPersisted ?? 0,
      requeuedPending: continued?.status === "PENDING",
    };
  }

  // "completed" sem evidência (nenhum arquivo no sandbox — novo ou de
  // checkpoint — e nenhum artifact) NÃO é sucesso: job FAILED com motivo
  // explícito. Arquivos só existem após um passo ok, então eles são a prova.
  if (
    run.status === "failed" ||
    !((run.files?.length ?? 0) > 0 || (run.artifactsPersisted ?? 0) > 0)
  ) {
    await completeRuntimeJob(opts.jobId, opts.lockToken, "FAILED", "CHAT_BUILD_NO_ARTIFACTS");
    return {
      done: true,
      status: "FAILED",
      note: "CHAT_BUILD_NO_ARTIFACTS",
      buildStatus: run.status ?? "failed",
      artifactsPersisted: run.artifactsPersisted ?? 0,
      requeuedPending: false,
    };
  }

  // Entrega na conversa: antes o texto final do build durável era
  // descartado e a URL do deploy nunca chegava ao usuário.
  await persistAssistantMessage(cbPayload.conversationId, run.finalText, {
    source: "chat_build_completed",
  });
  await completeRuntimeJob(opts.jobId, opts.lockToken, "SUCCEEDED");
  return {
    done: true,
    status: "SUCCEEDED",
    note: run.status ?? "completed",
    buildStatus: run.status ?? "completed",
    artifactsPersisted: run.artifactsPersisted ?? 0,
    requeuedPending: false,
  };
}
