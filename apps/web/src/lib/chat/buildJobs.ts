/**
 * Execução durável da criação no Chat (kind "chat_build").
 *
 * Conecta o fluxo de criação do Chat à fila durável existente (runtime_jobs),
 * SEM transformar a criação em missão do Cockpit: missionId e executionId são
 * nulos; o estado do build (iterações, arquivos, contexto de tools) vive no
 * payload do job e é atualizado a cada fatia de orçamento (checkpoint).
 *
 * Migration 0035 (aplicação manual no Neon pelo mantenedor) torna mission_id e
 * execution_id nullable e cria índice único parcial para idempotência de
 * builds ativos por usuário+conversa.
 */

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { runtimeJobs, writeGates } from "@plutao/db";
import { getDb } from "@/lib/db";
import { publishRuntimeWorkerWake } from "@/lib/runtime/workerQueue";
import { WAKE_PUBLISH_FAILED } from "@/lib/runtime/runtimeJobErrors";
import { sanitizeError } from "@/lib/security/sanitize";
import {
  CHAT_BUILD_PLAN_CAPABILITY,
  CHAT_BUILD_PLAN_PROVIDER,
  createChatBuildPlanGate,
  formatChatBuildPlan,
  generateChatBuildPlan,
  type ChatBuildPlan,
} from "./buildPlan";
import type { ModelConfig } from "@/lib/runtime/model/types";
import type { PersistedChatBuildState } from "./buildRunner";

export const CHAT_BUILD_JOB_KIND = "chat_build";

export type ChatBuildJobPayload = {
  conversationId: string;
  gateId: string | null;
  plan: ChatBuildPlan | null;
  userText: string;
  buildState: PersistedChatBuildState | null;
};

export function parseChatBuildJobPayload(raw: unknown): ChatBuildJobPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const conversationId = typeof rec.conversationId === "string" ? rec.conversationId : "";
  if (!conversationId) return null;
  const plan = rec.plan && typeof rec.plan === "object" ? (rec.plan as ChatBuildPlan) : null;
  const buildState =
    rec.buildState && typeof rec.buildState === "object"
      ? (rec.buildState as PersistedChatBuildState)
      : null;
  return {
    conversationId,
    gateId: typeof rec.gateId === "string" ? rec.gateId : null,
    plan,
    userText: typeof rec.userText === "string" ? rec.userText : "",
    buildState,
  };
}

const ACTIVE_STATUSES = ["PENDING", "RUNNING", "WAITING_APPROVAL"] as const;

export async function getActiveChatBuildJob(userId: string, conversationId: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(runtimeJobs)
    .where(
      and(
        eq(runtimeJobs.userId, userId),
        eq(runtimeJobs.kind, CHAT_BUILD_JOB_KIND),
        inArray(runtimeJobs.status, [...ACTIVE_STATUSES]),
        sql`${runtimeJobs.payload}->>'conversationId' = ${conversationId}`
      )
    )
    .orderBy(desc(runtimeJobs.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Enfileira um job durável de criação no Chat. Idempotente: se já existe um
 * build ativo para usuário+conversa (índice único parcial da migration 0035),
 * o job existente é retornado sem duplicação.
 */
export async function enqueueChatBuildJob(opts: {
  userId: string;
  conversationId: string;
  gateId: string;
  plan: ChatBuildPlan | null;
  userText: string;
}) {
  const existing = await getActiveChatBuildJob(opts.userId, opts.conversationId);
  if (existing) return { job: existing, created: false as const };
  const payload: ChatBuildJobPayload = {
    conversationId: opts.conversationId,
    gateId: opts.gateId,
    plan: opts.plan,
    userText: opts.userText,
    buildState: null,
  };
  const db = getDb();
  const inserted = await db
    .insert(runtimeJobs)
    .values({
      userId: opts.userId,
      missionId: null,
      executionId: null,
      kind: CHAT_BUILD_JOB_KIND,
      status: "PENDING",
      payload,
      maxAttempts: 10,
      availableAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning();
  const job = inserted[0] ?? (await getActiveChatBuildJob(opts.userId, opts.conversationId));
  if (!job) throw new Error("CHAT_BUILD_JOB_NOT_CREATED");
  // Acorda o worker (Vercel Queues) só quando este enqueue realmente inseriu
  // o job. Sem isso, missões criadas pelo Chat dependiam só do cron de 2 min
  // do GitHub Actions — que não dispara de forma confiável — e ficavam
  // PENDING até o botão manual. O wake é só um sinal: o job no banco continua
  // sendo a fonte de verdade e o publish nunca derruba o enqueue (retorna
  // "disabled"/"failed" em vez de lançar). Se o insert sofreu conflito e o
  // job foi recuperado, quem publicou o wake foi o enqueue concorrente.
  // Se o publish falhar, o código WAKE_PUBLISH_FAILED fica em lastError do
  // job (visível no detalhe da missão) em vez de sumir num console.warn.
  if (inserted[0]) {
    const wake = await publishRuntimeWorkerWake("mission_enqueued");
    if (wake === "failed") {
      try {
        await db
          .update(runtimeJobs)
          .set({ lastError: WAKE_PUBLISH_FAILED })
          .where(eq(runtimeJobs.id, inserted[0].id));
      } catch {
        // Best-effort: o job já está persistido; o cron é o caminho de recuperação.
      }
    }
  }
  return { job, created: true as const };
}

/** Checkpoint: substitui o payload do job com o estado mais recente do build. */
export async function updateChatBuildJobState(jobId: string, payload: ChatBuildJobPayload) {
  const db = getDb();
  const [job] = await db
    .update(runtimeJobs)
    .set({ payload, updatedAt: new Date() })
    .where(eq(runtimeJobs.id, jobId))
    .returning();
  return job ?? null;
}

export async function getPendingPlanGate(userId: string, conversationId: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(writeGates)
    .where(
      and(
        eq(writeGates.userId, userId),
        eq(writeGates.provider, CHAT_BUILD_PLAN_PROVIDER),
        eq(writeGates.capability, CHAT_BUILD_PLAN_CAPABILITY),
        eq(writeGates.target, conversationId),
        eq(writeGates.status, "pending")
      )
    )
    .orderBy(desc(writeGates.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/** Gate de plano aprovado sem job enfileirado (recuperação pós-falha). */
export async function getApprovedPlanGate(userId: string, conversationId: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(writeGates)
    .where(
      and(
        eq(writeGates.userId, userId),
        eq(writeGates.provider, CHAT_BUILD_PLAN_PROVIDER),
        eq(writeGates.capability, CHAT_BUILD_PLAN_CAPABILITY),
        eq(writeGates.target, conversationId),
        eq(writeGates.status, "approved")
      )
    )
    .orderBy(desc(writeGates.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Deriva o contexto de execução do worker a partir do payload do job
 * (fail-closed): sem pedido original E sem checkpoint não há o que executar.
 * O plano aprovado é incorporado de forma explícita e fiel ao prompt.
 */
export function resolveChatBuildRunContext(payload: ChatBuildJobPayload): {
  userText: string;
  planText: string | null;
} | null {
  if (!payload.userText && !payload.buildState) return null;
  return {
    userText: payload.userText,
    planText: payload.plan ? formatChatBuildPlan(payload.plan) : null,
  };
}

export type ChatBuildRequestOutcome =
  | { mode: "plan_created"; gateId: string; planText: string }
  | { mode: "awaiting_approval"; gateId: string }
  | { mode: "queued"; jobId: string }
  | { mode: "skipped"; notice: string };

/**
 * Orquestração do ciclo de vida do build no Chat:
 *  - job ativo → execução durável já em andamento (nada duplicado);
 *  - gate pendente → aguardando aprovação (NENHUMA tool roda);
 *  - gate aprovado sem job → recuperação: enfileira o job;
 *  - caso novo → gera plano e cria o gate de aprovação.
 */
export async function handleChatBuildRequest(opts: {
  userId: string;
  conversationId: string | null;
  userText: string;
  history: Array<{ role: string; content: string }>;
  modelConfig: ModelConfig;
  connectorBlock?: string;
}): Promise<ChatBuildRequestOutcome> {
  const conversationId = opts.conversationId;
  if (!conversationId) {
    return { mode: "skipped", notice: "AVISO DO SISTEMA: a criação no Chat requer uma conversa ativa." };
  }

  const active = await getActiveChatBuildJob(opts.userId, conversationId);
  if (active) {
    return { mode: "queued", jobId: active.id };
  }

  const pendingGate = await getPendingPlanGate(opts.userId, conversationId);
  if (pendingGate) {
    return { mode: "awaiting_approval", gateId: pendingGate.id };
  }

  const approvedGate = await getApprovedPlanGate(opts.userId, conversationId);
  if (approvedGate) {
    const gatePayload = (approvedGate.payload || {}) as {
      conversationId?: string;
      plan?: ChatBuildPlan;
      userText?: string;
    };
    try {
      const enqueued = await enqueueChatBuildJob({
        userId: opts.userId,
        conversationId,
        gateId: approvedGate.id,
        plan: gatePayload.plan ?? null,
        userText: gatePayload.userText ?? opts.userText,
      });
      return { mode: "queued", jobId: enqueued.job.id };
    } catch (e) {
      return {
        mode: "skipped",
        notice: "AVISO DO SISTEMA: falha ao retomar a execução durável do plano aprovado: " + sanitizeError(e),
      };
    }
  }

  let plan: ChatBuildPlan | null = null;
  try {
    plan = await generateChatBuildPlan(opts);
  } catch (e) {
    return { mode: "skipped", notice: "Falha ao gerar o plano de criação: " + sanitizeError(e) };
  }
  if (!plan) {
    return {
      mode: "skipped",
      notice: "Falha ao gerar o plano de criação (resposta do modelo sem o JSON esperado).",
    };
  }

  const gate = await createChatBuildPlanGate({
    userId: opts.userId,
    conversationId,
    plan,
    userText: opts.userText,
  });
  return { mode: "plan_created", gateId: gate.id, planText: formatChatBuildPlan(plan) };
}

/**
 * F1 — job chat_build aguarda aprovação do card (repo/push/deploy).
 * Sem isto o job era encerrado como sucesso ao bater no gate e aprovar
 * não retomava nada (gate.executionId = conversationId, job sem
 * executionId: releaseRuntimeJobAfterApproval era no-op).
 */
export async function waitChatBuildJobForApproval(jobId: string, lockToken: string) {
  const db = getDb();
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: "WAITING_APPROVAL",
      lastError: "WAITING_APPROVAL",
      lockedAt: null,
      lockToken: null,
      completedAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(runtimeJobs.id, jobId),
        eq(runtimeJobs.lockToken, lockToken),
        eq(runtimeJobs.status, "RUNNING")
      )
    )
    .returning();
  return job ?? null;
}

/**
 * F1 — decisão do card retoma o build: injeta o resultado real da escrita
 * aprovada (ou a rejeição/falha) no checkpoint e volta o job para a fila.
 * No-op honesto quando não há build aguardando nesta conversa (missões e
 * outros fluxos não são afetados).
 */
export async function resumeChatBuildAfterGate(opts: {
  userId: string;
  conversationId: string;
  gateId: string;
  provider: string;
  capability: string;
  ok: boolean;
  outputOrError: string;
}): Promise<boolean> {
  const job = await getActiveChatBuildJob(opts.userId, opts.conversationId);
  if (!job || job.status !== "WAITING_APPROVAL") return false;
  const payload = parseChatBuildJobPayload(job.payload);
  if (!payload?.buildState) return false;
  if (payload.buildState.pendingGate && payload.buildState.pendingGate.gateId !== opts.gateId) {
    return false;
  }
  const resultMessage = {
    role: "user" as const,
    content: opts.ok
      ? `Aprovação concedida e escrita executada (${opts.provider}/${opts.capability}). Resultado real: ${opts.outputOrError.slice(0, 1500)}\nContinue o plano a partir daqui sem repetir esta escrita. Se houve deploy, confira o estado (deployment_get) até READY e entregue a URL final na conversa.`
      : `A escrita (${opts.provider}/${opts.capability}) não foi executada: ${opts.outputOrError.slice(0, 500)}\nInforme o usuário com honestidade e siga o que for possível sem repetir a mesma chamada.`,
  };
  const nextPayload: ChatBuildJobPayload = {
    ...payload,
    buildState: {
      ...payload.buildState,
      pendingGate: null,
      toolContextMessages: [...payload.buildState.toolContextMessages, resultMessage],
    },
  };
  const db = getDb();
  const [updated] = await db
    .update(runtimeJobs)
    .set({
      status: "PENDING",
      payload: nextPayload,
      availableAt: new Date(),
      lastError: null,
      lockedAt: null,
      lockToken: null,
      completedAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(runtimeJobs.id, job.id),
        eq(runtimeJobs.userId, opts.userId),
        eq(runtimeJobs.status, "WAITING_APPROVAL")
      )
    )
    .returning();
  if (!updated) return false;
  await publishRuntimeWorkerWake("write_gate_resolved");
  return true;
}
