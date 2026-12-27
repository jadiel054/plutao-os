import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { executions, missions, runtimeJobs } from "@plutao/db";
import { getDb } from "@/lib/db";
import { sanitizeError } from "@/lib/security/sanitize";
import { RECOVERED_EXPIRED_LEASE_ERROR, WAKE_PUBLISH_FAILED } from "./runtimeJobErrors";
import { queueExecution } from "./service";
import { publishRuntimeWorkerWake } from "./workerQueue";

export const RUNTIME_JOB_LEASE_MS = 8 * 60 * 1000;
export const RUNTIME_JOB_RETRY_DELAY_MS = 30 * 1000;
export const RUNTIME_JOB_CONTINUATION_DELAY_MS = 1_000;
export const RUNTIME_JOB_MAX_ATTEMPTS = 40;
/**
 * PENDING "antigo": elegível para o claim há mais de 15 minutos sem que nenhum
 * worker o tenha reivindicado. Não é alterado pela recuperação — apenas
 * reportado como `STALE_PENDING` para o operador.
 */
export const RUNTIME_JOB_STALE_PENDING_MS = 15 * 60 * 1000;
/** Teto de jobs por passagem de recuperação (evita varredura longa em serverless). */
export const RUNTIME_JOB_RECOVERY_LIMIT = 50;

export type RuntimeJobStatus = "PENDING" | "RUNNING" | "WAITING_APPROVAL" | "SUCCEEDED" | "FAILED" | "CANCELLED";
export type RuntimeJobTerminalStatus = "SUCCEEDED" | "FAILED" | "CANCELLED";

export type RuntimeJobPayload = {
  currentTaskId?: string | null;
  conversationId?: string | null;
  maxIterations?: number;
  requestId?: string | null;
};

export type RuntimeJobOutcome =
  | { action: "succeed"; status: "SUCCEEDED"; reason: string }
  | { action: "cancel"; status: "CANCELLED"; reason: string }
  | { action: "fail"; status: "FAILED"; reason: string }
  | { action: "retry"; status: "FAILED" | "PENDING"; reason: string };

function asPayload(raw: unknown): RuntimeJobPayload {
  if (!raw || typeof raw !== "object") return {};
  const value = raw as Record<string, unknown>;
  return {
    currentTaskId: typeof value.currentTaskId === "string" ? value.currentTaskId : null,
    conversationId: typeof value.conversationId === "string" ? value.conversationId : null,
    maxIterations: typeof value.maxIterations === "number" ? value.maxIterations : undefined,
    requestId: typeof value.requestId === "string" ? value.requestId : null,
  };
}

/**
 * A execução do job é bem-sucedida somente quando a execution persistida
 * terminou em COMPLETED *e* a missão terminou em COMPLETED. O retorno do
 * modelo/worker nunca pode, sozinho, transformar uma execution FAILED em
 * runtime_jobs.SUCCEEDED — e uma execution COMPLETED com a missão ainda
 * aberta (ex.: VERIFYING com DoD reprovado) também não pode virar SUCCEEDED:
 * a missão órfã em VERIFYING era o falso-sucesso do caminho principal.
 * Nesse caso o job falha com MISSION_DOD_NOT_PASSED (a missão vai para
 * CORRECTING em runAutonomousMissionServer e pode ser retomada), e estados
 * abertos inesperados voltam para a fila como PENDING para reavaliação.
 */
export function resolveRuntimeJobOutcome(
  result: { ok?: boolean; error?: string; message?: string } | null,
  executionStatus: string | null | undefined,
  missionStatus?: string | null
): RuntimeJobOutcome {
  const status = String(executionStatus ?? "").toUpperCase();
  const mission = String(missionStatus ?? "").toUpperCase();
  if (mission === "CANCELLED") {
    return { action: "cancel", status: "CANCELLED", reason: result?.error ?? "MISSION_CANCELLED" };
  }
  if (["FAILED", "INCONCLUSIVE"].includes(mission)) {
    return { action: "fail", status: "FAILED", reason: result?.error ?? "MISSION_FAILED" };
  }
  if (status === "COMPLETED") {
    if (mission === "VERIFYING" || mission === "CORRECTING") {
      return { action: "fail", status: "FAILED", reason: "MISSION_DOD_NOT_PASSED" };
    }
    // Execution terminou mas a missão continua aberta num estado conhecido e
    // inesperado: nunca declarar sucesso — volta para a fila para reavaliação.
    // Missão desconhecida/ausente mantém o comportamento anterior (só a
    // execution prova o término).
    if (mission && mission !== "COMPLETED") {
      return { action: "retry", status: "PENDING", reason: "EXECUTION_COMPLETED_MISSION_OPEN" };
    }
    return { action: "succeed", status: "SUCCEEDED", reason: result?.error ?? "EXECUTION_COMPLETED" };
  }
  if (status === "CANCELLED") {
    return { action: "cancel", status: "CANCELLED", reason: result?.error ?? "EXECUTION_CANCELLED" };
  }
  if (status === "FAILED") {
    return { action: "fail", status: "FAILED", reason: result?.error ?? "EXECUTION_FAILED" };
  }
  if (["PENDING", "RUNNING", "PAUSED", "INTERRUPTED"].includes(status)) {
    return { action: "retry", status: "PENDING", reason: "EXECUTION_NOT_TERMINAL" };
  }
  return { action: "retry", status: "PENDING", reason: result?.error ?? "EXECUTION_STATE_UNKNOWN" };
}

/**
 * Acorda o worker para um job PENDING recém-(re)enfileirado. O wake é
 * publicado aqui, no ponto único de enqueue — e não em cada chamador — porque
 * foi exatamente um chamador sem publish (`maybeCreateAutoMission`, caminho do
 * chat) que deixou a missão 1444a107 PENDING por ~14 min no reteste pós-merge
 * #233+#234, enquanto a #234 só tinha coberto `enqueueChatBuildJob`. Se o
 * publish falhar, o código WAKE_PUBLISH_FAILED fica em `lastError` do job:
 * o wake falho deixa de ser um `console.warn` invisível e passa a aparecer no
 * detalhe da missão (o claim limpa `lastError`, então o marcador some quando
 * o worker reivindica o job). Best-effort: o job já está persistido e o cron
 * é o caminho de recuperação — nada aqui derruba o enqueue.
 */
async function wakePendingJob(job: { id: string; status: string | null }): Promise<void> {
  if (String(job.status).toUpperCase() !== "PENDING") return;
  try {
    const result = await publishRuntimeWorkerWake("mission_enqueued");
    if (result === "failed") {
      // CAS: só carimba se o job continua PENDING. Sem o predicado, um worker
      // que reivindicou o job entre o enqueue e o publish receberia o marcador
      // por cima do estado RUNNING (o claim limpa lastError; o carimbo tardio
      // o reintroduziria num job saudável em execução).
      await getDb()
        .update(runtimeJobs)
        .set({ lastError: WAKE_PUBLISH_FAILED })
        .where(and(eq(runtimeJobs.id, job.id), eq(runtimeJobs.status, "PENDING")));
    }
  } catch {
    // O job já está persistido; o cron é o caminho de recuperação.
  }
}

export async function enqueueMissionExecutionJob(opts: {
  missionId: string;
  userId: string;
  currentTaskId?: string | null;
  conversationId?: string | null;
  maxIterations?: number;
  maxAttempts?: number;
  requestId?: string | null;
}) {
  const started = await queueExecution({
    missionId: opts.missionId,
    userId: opts.userId,
    currentTaskId: opts.currentTaskId ?? null,
  });
  const execution = started.execution;
  if (!execution?.id) throw new Error("EXECUTION_NOT_CREATED");

  const db = getDb();
  const existing = await db
    .select()
    .from(runtimeJobs)
    .where(eq(runtimeJobs.executionId, execution.id))
    .limit(1);
  const payload: RuntimeJobPayload = {
    currentTaskId: opts.currentTaskId ?? null,
    conversationId: opts.conversationId ?? null,
    maxIterations: opts.maxIterations,
    requestId: opts.requestId ?? null,
  };
  const maxAttempts = Math.max(1, Math.min(200, Math.floor(opts.maxAttempts ?? RUNTIME_JOB_MAX_ATTEMPTS)));
  let row = existing[0];
  if (!row) {
    // Dois enqueues concorrentes da mesma execution: o índice único em
    // execution_id faz o perdedor não inserir nada em vez de estourar
    // unique-violation; ele relê a linha vencedora e segue o caminho de
    // job existente abaixo.
    const [job] = await db
      .insert(runtimeJobs)
      .values({
        userId: opts.userId,
        missionId: opts.missionId,
        executionId: execution.id,
        kind: "mission_execution",
        status: "PENDING",
        payload,
        maxAttempts,
        availableAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing({ target: runtimeJobs.executionId })
      .returning();
    if (job) {
      await wakePendingJob(job);
      return { job, execution, created: true as const };
    }
    const [raced] = await db
      .select()
      .from(runtimeJobs)
      .where(eq(runtimeJobs.executionId, execution.id))
      .limit(1);
    if (!raced) throw new Error("JOB_NOT_CREATED");
    row = raced;
  }

  if (row.status === "SUCCEEDED" || row.status === "RUNNING" || row.status === "WAITING_APPROVAL") {
    return { job: row, execution, created: false as const };
  }
  // CAS: só reenfileira se o job continua num estado reenfileirável. Sem o
  // predicado, um worker que reivindicou o job (PENDING -> RUNNING) entre a
  // leitura acima e este update teria o lock apagado e attempts zerado por
  // baixo da execução em andamento — execução duplicada do mesmo job.
  const [requeued] = await db
    .update(runtimeJobs)
    .set({
      status: "PENDING",
      payload,
      maxAttempts,
      attempts: 0,
      availableAt: new Date(),
      lockedAt: null,
      lockToken: null,
      lastError: null,
      completedAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(eq(runtimeJobs.id, row.id), inArray(runtimeJobs.status, ["PENDING", "FAILED", "CANCELLED"]))
    )
    .returning();
  if (!requeued) {
    // Perdeu a corrida: o estado atual (RUNNING/SUCCEEDED/WAITING_APPROVAL)
    // é a verdade — devolve sem tocar.
    const [current] = await db
      .select()
      .from(runtimeJobs)
      .where(eq(runtimeJobs.id, row.id))
      .limit(1);
    const job = current ?? row;
    await wakePendingJob(job);
    return { job, execution, created: false as const };
  }
  await wakePendingJob(requeued);
  return { job: requeued, execution, created: false as const };
}

/**
 * Claim atômico — FONTE ÚNICA compartilhada pelo worker cron e pelo
 * processamento manual do Cockpit. Duas instâncias não obtêm o mesmo job
 * (`FOR UPDATE SKIP LOCKED`); com `userId` o escopo fica restrito ao dono.
 *
 * Contagem de tentativas: o claim consome uma tentativa por execução. Quando a
 * recuperação acabou de devolver o job (`RECOVERED_EXPIRED_LEASE`), a tentativa
 * do crash já foi contabilizada ali e o claim não soma de novo — `attempts`
 * permanece igual ao número de execuções iniciadas.
 */
export async function claimNextRuntimeJob(opts: { userId?: string } = {}) {
  const db = getDb();
  const now = new Date();
  const staleBefore = new Date(now.getTime() - RUNTIME_JOB_LEASE_MS);
  const lockToken = randomUUID();
  const userFilter = opts.userId ? sql`AND user_id = ${opts.userId}` : sql``;
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: "RUNNING",
      lockedAt: now,
      lockToken,
      attempts: sql`CASE
        WHEN ${runtimeJobs.lastError} LIKE ${`${RECOVERED_EXPIRED_LEASE_ERROR}%`} THEN ${runtimeJobs.attempts}
        ELSE ${runtimeJobs.attempts} + 1
      END`,
      lastError: null,
      updatedAt: now,
    })
    .where(sql`${runtimeJobs.id} = (
      SELECT id
      FROM runtime_jobs
      WHERE attempts < max_attempts
        AND (
          (status = 'PENDING' AND available_at <= ${now})
          OR (status = 'RUNNING' AND locked_at < ${staleBefore})
        )
        ${userFilter}
      ORDER BY available_at ASC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )`)
    .returning();
  return job ?? null;
}

/** Claim restrito ao dono — usado pelo “Processar fila agora” do Cockpit. */
export async function claimNextRuntimeJobForUser(userId: string) {
  return claimNextRuntimeJob({ userId });
}

/**
 * Renova o lease de um job em execução (heartbeat). Deve ser chamado
 * periodicamente pelo executor enquanto o job estiver trabalhando. Retorna
 * null quando o lock foi perdido (lease expirado e reclamado por outro
 * worker), sinalizando que o trabalho atual deve parar cooperativamente.
 */
export async function renewRuntimeJobLease(jobId: string, lockToken: string) {
  const db = getDb();
  const now = new Date();
  const [job] = await db
    .update(runtimeJobs)
    .set({ lockedAt: now, updatedAt: now })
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

/** Compatibilidade para callers antigos: só faz lease de um job PENDING específico. */
export async function leaseRuntimeJob(jobId: string) {
  const db = getDb();
  const now = new Date();
  const lockToken = randomUUID();
  const [job] = await db
    .update(runtimeJobs)
    .set({ status: "RUNNING", lockedAt: now, lockToken, updatedAt: now })
    .where(and(eq(runtimeJobs.id, jobId), eq(runtimeJobs.status, "PENDING")))
    .returning();
  return job ?? null;
}

export async function completeRuntimeJob(
  jobId: string,
  lockToken: string,
  status: RuntimeJobTerminalStatus,
  error?: string
) {
  const db = getDb();
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status,
      lastError: status === "SUCCEEDED" ? null : sanitizeError(error, `JOB_${status}`),
      lockedAt: null,
      lockToken: null,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(eq(runtimeJobs.id, jobId), eq(runtimeJobs.lockToken, lockToken), eq(runtimeJobs.status, "RUNNING"))
    )
    .returning();
  return job ?? null;
}

/** Requeues the same execution after exactly one graph node has been processed. */
export async function continueRuntimeJob(jobId: string, lockToken: string) {
  const db = getDb();
  const now = new Date();
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: "PENDING",
      availableAt: new Date(now.getTime() + RUNTIME_JOB_CONTINUATION_DELAY_MS),
      lastError: null,
      attempts: sql`GREATEST(${runtimeJobs.attempts} - 1, 0)`,
      lockedAt: null,
      lockToken: null,
      completedAt: null,
      updatedAt: now,
    })
    .where(
      and(eq(runtimeJobs.id, jobId), eq(runtimeJobs.lockToken, lockToken), eq(runtimeJobs.status, "RUNNING"))
    )
    .returning();
  return job ?? null;
}

export async function waitRuntimeJobForApproval(jobId: string, lockToken: string) {
  const db = getDb();
  const now = new Date();
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: "WAITING_APPROVAL",
      lastError: "WAITING_APPROVAL",
      attempts: sql`GREATEST(${runtimeJobs.attempts} - 1, 0)`,
      lockedAt: null,
      lockToken: null,
      completedAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(runtimeJobs.id, jobId),
        eq(runtimeJobs.lockToken, lockToken),
        eq(runtimeJobs.status, "RUNNING"),
        sql`EXISTS (
          SELECT 1 FROM write_gates
          WHERE write_gates.execution_id = ${runtimeJobs.executionId}
            AND write_gates.user_id = ${runtimeJobs.userId}
            AND write_gates.status IN ('pending', 'approved', 'executing')
        )`
      )
    )
    .returning();
  return job ?? null;
}

export async function releaseRuntimeJobAfterApproval(executionId: string, userId: string) {
  const db = getDb();
  const now = new Date();
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: "PENDING",
      availableAt: now,
      lastError: null,
      lockedAt: null,
      lockToken: null,
      completedAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(runtimeJobs.executionId, executionId),
        eq(runtimeJobs.userId, userId),
        eq(runtimeJobs.status, "WAITING_APPROVAL")
      )
    )
    .returning();
  return job ?? null;
}

/**
 * Recuperação de abort: devolve o lock de um job que permaneceu RUNNING com o
 * token informado (invocation abortou entre o claim e a conclusão). Verifica o
 * estado atual antes de agir: jobs já terminais ou re-enfileirados são
 * intocados, mesmo quando a camada de persistência não aplica os predicados.
 */
export async function releaseAbortedRuntimeJob(jobId: string, lockToken: string) {
  const db = getDb();
  const [current] = await db
    .select({ status: runtimeJobs.status, lockToken: runtimeJobs.lockToken })
    .from(runtimeJobs)
    .where(eq(runtimeJobs.id, jobId))
    .limit(1);
  if (!current || current.status !== "RUNNING" || current.lockToken !== lockToken) return null;
  return retryRuntimeJob(jobId, lockToken, "worker_abort_recovery");
}

/** Reabre jobs em espera quando nenhum gate vinculado continua ativo. */
export async function releaseResolvedApprovalJobs(limit = 50) {
  const db = getDb();
  const rows = await db
    .select({ id: runtimeJobs.id })
    .from(runtimeJobs)
    .where(
      and(
        eq(runtimeJobs.status, "WAITING_APPROVAL"),
        sql`NOT EXISTS (
          SELECT 1 FROM write_gates
          WHERE write_gates.execution_id = ${runtimeJobs.executionId}
            AND write_gates.user_id = ${runtimeJobs.userId}
            AND write_gates.status IN ('pending', 'approved', 'executing')
        )`
      )
    )
    .orderBy(desc(runtimeJobs.updatedAt))
    .limit(Math.max(1, Math.min(200, limit)));

  const released: string[] = [];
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
      .where(
        and(
          eq(runtimeJobs.id, row.id),
          eq(runtimeJobs.status, "WAITING_APPROVAL"),
          sql`NOT EXISTS (
            SELECT 1 FROM write_gates
            WHERE write_gates.execution_id = ${runtimeJobs.executionId}
              AND write_gates.user_id = ${runtimeJobs.userId}
              AND write_gates.status IN ('pending', 'approved', 'executing')
          )`
        )
      )
      .returning({ id: runtimeJobs.id });
    if (updated) released.push(updated.id);
  }
  return released;
}

export async function retryRuntimeJob(jobId: string, lockToken: string, error: string) {
  const db = getDb();
  const now = new Date();
  const safeError = sanitizeError(error, "JOB_FAILED");

  // Read current attempts under the same ownership conditions.
  // Avoids SQL CASE + Date parameter type inference issues in Postgres.
  const [current] = await db
    .select({
      attempts: runtimeJobs.attempts,
      maxAttempts: runtimeJobs.maxAttempts,
    })
    .from(runtimeJobs)
    .where(
      and(
        eq(runtimeJobs.id, jobId),
        eq(runtimeJobs.lockToken, lockToken),
        eq(runtimeJobs.status, "RUNNING")
      )
    )
    .limit(1);

  if (!current) return null;

  const isTerminal = current.attempts >= current.maxAttempts;
  const nextStatus: RuntimeJobStatus = isTerminal ? "FAILED" : "PENDING";
  const completedAt = isTerminal ? now : null;

  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: nextStatus,
      availableAt: new Date(now.getTime() + RUNTIME_JOB_RETRY_DELAY_MS),
      lastError: safeError,
      lockedAt: null,
      lockToken: null,
      updatedAt: now,
      completedAt,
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

/** Cancela um job ligado à execution quando o usuário interrompe a missão. */
export async function cancelRuntimeJobForExecution(executionId: string, userId: string, reason = "CANCELLED_BY_USER") {
  const db = getDb();
  const now = new Date();
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: "CANCELLED",
      lastError: sanitizeError(reason, "CANCELLED_BY_USER"),
      lockedAt: null,
      lockToken: null,
      completedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(runtimeJobs.executionId, executionId),
        eq(runtimeJobs.userId, userId),
        inArray(runtimeJobs.status, ["PENDING", "RUNNING", "WAITING_APPROVAL"])
      )
    )
    .returning();
  return job ?? null;
}

/**
 * Decisão pura da reconciliação de um job TERMINAL contra execution + missão.
 * Retorna o status que o job deveria ter, ou null quando já está consistente
 * (ou quando não é terminal — job vivo nunca é tocado pela reconciliação).
 *
 * A regra é a mesma de `resolveRuntimeJobOutcome` (fonte única do worker):
 * sucesso exige execution COMPLETED *e* missão COMPLETED. A versão anterior
 * olhava só a execution: job FAILED/CANCELLED com execution COMPLETED e
 * missão ainda VERIFYING/CORRECTING (DoD reprovado) era promovido a
 * SUCCEEDED — falso-sucesso — e job SUCCEEDED com missão aberta nunca era
 * corrigido. Job FAILED com execution/missão ainda abertas volta a PENDING
 * (retomada: nenhum worker reivindica FAILED), exceto sem orçamento de
 * tentativas — aí fica FAILED em vez de oscilar PENDING<->FAILED a cada
 * passagem. Job CANCELLED só é promovido com prova completa (execution +
 * missão COMPLETED); nunca é ressuscitado para PENDING, para não brigar
 * com um stop do usuário ainda em propagação.
 */
export function resolveReconciledJobStatus(opts: {
  jobStatus: string | null | undefined;
  executionStatus: string | null | undefined;
  missionStatus: string | null | undefined;
  attempts?: number;
  maxAttempts?: number;
}): RuntimeJobStatus | null {
  const job = String(opts.jobStatus ?? "").toUpperCase();
  if (job !== "SUCCEEDED" && job !== "FAILED" && job !== "CANCELLED") return null;
  const outcome = resolveRuntimeJobOutcome(null, opts.executionStatus, opts.missionStatus);
  const desired: RuntimeJobStatus = outcome.action === "retry" ? "PENDING" : outcome.status;
  if (desired === job) return null;
  if (job === "CANCELLED" && desired !== "SUCCEEDED") return null;
  if (
    job === "FAILED" &&
    desired === "PENDING" &&
    typeof opts.attempts === "number" &&
    typeof opts.maxAttempts === "number" &&
    opts.attempts >= opts.maxAttempts
  ) {
    return null;
  }
  return desired;
}

/**
 * Corrige divergências terminais criadas por versões anteriores do worker,
 * julgando job × execution × missão (não só job × execution). O update é
 * CAS completo: só age se job, execution e missão continuam exatamente nos
 * estados lidos — uma transição concorrente (ex.: missão conclui entre a
 * leitura e o update) aborta o reparo em vez de sobrescrever estado novo
 * com decisão velha.
 */
export async function reconcileRuntimeJobStates(limit = 100) {
  const db = getDb();
  const rows = await db
    .select({
      jobId: runtimeJobs.id,
      jobStatus: runtimeJobs.status,
      attempts: runtimeJobs.attempts,
      maxAttempts: runtimeJobs.maxAttempts,
      executionId: runtimeJobs.executionId,
      executionStatus: executions.status,
      missionStatus: missions.status,
    })
    .from(runtimeJobs)
    .innerJoin(executions, eq(runtimeJobs.executionId, executions.id))
    .innerJoin(missions, eq(executions.missionId, missions.id))
    .where(
      // Candidatos divergentes (superconjunto da decisão pura, que é o
      // árbitro final): sem este filtro, o LIMIT seria consumido por jobs
      // terminais saudáveis recentes e divergências antigas nunca chegariam.
      or(
        and(
          eq(runtimeJobs.status, "SUCCEEDED"),
          sql`NOT (${executions.status} = 'COMPLETED' AND ${missions.status} = 'COMPLETED')`
        ),
        and(
          eq(runtimeJobs.status, "FAILED"),
          or(
            eq(missions.status, "CANCELLED"),
            eq(executions.status, "CANCELLED"),
            and(eq(executions.status, "COMPLETED"), eq(missions.status, "COMPLETED")),
            and(
              sql`${missions.status} NOT IN ('FAILED', 'INCONCLUSIVE', 'CANCELLED')`,
              or(
                sql`${executions.status} NOT IN ('FAILED', 'CANCELLED', 'COMPLETED')`,
                and(
                  eq(executions.status, "COMPLETED"),
                  sql`${missions.status} NOT IN ('COMPLETED', 'VERIFYING', 'CORRECTING')`
                )
              ),
              sql`${runtimeJobs.attempts} < ${runtimeJobs.maxAttempts}`
            )
          )
        ),
        and(
          eq(runtimeJobs.status, "CANCELLED"),
          eq(executions.status, "COMPLETED"),
          eq(missions.status, "COMPLETED")
        )
      )
    )
    .orderBy(desc(runtimeJobs.updatedAt))
    .limit(limit);

  const repaired: Array<{ jobId: string; executionId: string; from: string; to: RuntimeJobStatus }> = [];
  for (const row of rows) {
    const next = resolveReconciledJobStatus({
      jobStatus: row.jobStatus,
      executionStatus: row.executionStatus,
      missionStatus: row.missionStatus,
      attempts: row.attempts,
      maxAttempts: row.maxAttempts,
    });
    if (!next) continue;
    const updated = await db
      .update(runtimeJobs)
      .set({
        status: next,
        lastError: next === "SUCCEEDED" ? null : `STATE_RECONCILED_FROM_${row.jobStatus}`,
        availableAt: next === "PENDING" ? new Date() : undefined,
        lockedAt: null,
        lockToken: null,
        completedAt: next === "PENDING" ? null : new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(runtimeJobs.id, row.jobId),
          eq(runtimeJobs.status, row.jobStatus),
          sql`EXISTS (
            SELECT 1 FROM executions
            JOIN missions ON missions.id = executions.mission_id
            WHERE executions.id = ${runtimeJobs.executionId}
              AND executions.status = ${row.executionStatus}
              AND missions.status = ${row.missionStatus}
          )`
        )
      )
      .returning({ id: runtimeJobs.id });
    if (updated[0]) {
      repaired.push({
        jobId: row.jobId,
        // chat_build não tem execution (migration 0035); reconcile só afeta missões.
        executionId: row.executionId ?? "",
        from: String(row.jobStatus),
        to: next,
      });
    }
  }
  return repaired;
}

/**
 * Decisão pura da recuperação de um lease expirado. Sem banco: só a regra.
 * - tentativa seguinte estoura o teto → FAILED (erro tipado);
 * - caso contrário → volta para PENDING com o lock limpo.
 */
export function decideExpiredLeaseAction(opts: { attempts: number; maxAttempts: number }): {
  status: "PENDING" | "FAILED";
  nextAttempts: number;
  reason: string;
} {
  const attempts = Number.isFinite(opts.attempts) ? Math.max(0, Math.floor(opts.attempts)) : 0;
  const maxAttempts = Number.isFinite(opts.maxAttempts) ? Math.max(1, Math.floor(opts.maxAttempts)) : 1;
  const nextAttempts = attempts + 1;
  if (nextAttempts >= maxAttempts) {
    return {
      status: "FAILED",
      nextAttempts,
      reason: `JOB_ATTEMPTS_EXHAUSTED: lease expirado sem conclusão (${nextAttempts}/${maxAttempts})`,
    };
  }
  return {
    status: "PENDING",
    nextAttempts,
    reason: `${RECOVERED_EXPIRED_LEASE_ERROR}: lease expirado sem conclusão`,
  };
}

export type RuntimeJobRecoveryItem = {
  jobId: string;
  status: "PENDING" | "FAILED";
  attempts: number;
  maxAttempts: number;
  code: "EXPIRED_LEASE_RECOVERED" | "JOB_ATTEMPTS_EXHAUSTED";
};

export type RuntimeJobRecoveryResult = {
  checkedAt: string;
  recovered: RuntimeJobRecoveryItem[];
  failed: RuntimeJobRecoveryItem[];
  /** PENDING elegível há mais de RUNTIME_JOB_STALE_PENDING_MS e ainda não reivindicado. */
  stalePending: { count: number; oldestAvailableAt: string | null };
  items: RuntimeJobRecoveryItem[];
};

function asIso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Recuperação de jobs presos (fonte única para cron e processamento manual).
 *
 * Invariantes:
 *  - só mexe em RUNNING cujo lease expirou (ou sem lock há mais que o lease);
 *  - job recuperado volta a PENDING com `attempts + 1` e lock limpo, ficando
 *    elegível ao claim imediatamente;
 *  - job que estouraria o teto de tentativas vira FAILED com erro tipado;
 *  - PENDING que já estourou o teto (nunca seria reivindicado, pois o claim
 *    exige `attempts < max_attempts`) vira FAILED;
 *  - PENDING antigo é apenas REPORTADO como STALE_PENDING — não é alterado;
 *  - nunca marca nada como SUCCEEDED (sucesso exige execution COMPLETED).
 */
export async function recoverStuckRuntimeJobs(
  opts: { userId?: string; now?: Date; limit?: number } = {}
): Promise<RuntimeJobRecoveryResult> {
  const db = getDb();
  const now = opts.now ?? new Date();
  const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? RUNTIME_JOB_RECOVERY_LIMIT)));
  const staleBefore = new Date(now.getTime() - RUNTIME_JOB_LEASE_MS);
  const stalePendingBefore = new Date(now.getTime() - RUNTIME_JOB_STALE_PENDING_MS);
  const userFilter = opts.userId ? eq(runtimeJobs.userId, opts.userId) : undefined;

  const items: RuntimeJobRecoveryItem[] = [];

  const expired = await db
    .select({
      id: runtimeJobs.id,
      attempts: runtimeJobs.attempts,
      maxAttempts: runtimeJobs.maxAttempts,
      lockToken: runtimeJobs.lockToken,
    })
    .from(runtimeJobs)
    .where(
      and(
        userFilter,
        eq(runtimeJobs.status, "RUNNING"),
        or(
          and(isNotNull(runtimeJobs.lockedAt), lt(runtimeJobs.lockedAt, staleBefore)),
          and(isNull(runtimeJobs.lockedAt), lt(runtimeJobs.updatedAt, staleBefore))
        )
      )
    )
    .orderBy(runtimeJobs.updatedAt)
    .limit(limit);

  for (const job of expired) {
    const decision = decideExpiredLeaseAction({ attempts: job.attempts, maxAttempts: job.maxAttempts });
    // CAS completo: só age se o job continua RUNNING com o MESMO lock lido
    // acima E o lease continua expirado no instante do update. Token igual
    // sozinho não basta: renewRuntimeJobLease mantém o token e só move
    // lockedAt — sem rechecar a expiração, um worker vivo que renovou o
    // heartbeat entre a leitura e o update tinha o job roubado mesmo assim
    // (duas execuções concorrentes do mesmo job).
    const guard = and(
      eq(runtimeJobs.id, job.id),
      eq(runtimeJobs.status, "RUNNING"),
      job.lockToken ? eq(runtimeJobs.lockToken, job.lockToken) : isNull(runtimeJobs.lockToken),
      or(
        and(isNotNull(runtimeJobs.lockedAt), lt(runtimeJobs.lockedAt, staleBefore)),
        and(isNull(runtimeJobs.lockedAt), lt(runtimeJobs.updatedAt, staleBefore))
      )
    );
    const [updated] = await db
      .update(runtimeJobs)
      .set(
        decision.status === "FAILED"
          ? {
              status: "FAILED",
              attempts: decision.nextAttempts,
              lastError: sanitizeError(decision.reason, "JOB_ATTEMPTS_EXHAUSTED"),
              lockedAt: null,
              lockToken: null,
              completedAt: now,
              updatedAt: now,
            }
          : {
              status: "PENDING",
              attempts: decision.nextAttempts,
              availableAt: now,
              lastError: decision.reason,
              lockedAt: null,
              lockToken: null,
              completedAt: null,
              updatedAt: now,
            }
      )
      .where(guard)
      .returning({ id: runtimeJobs.id, status: runtimeJobs.status, attempts: runtimeJobs.attempts });
    if (!updated) continue;
    items.push({
      jobId: updated.id,
      status: decision.status,
      attempts: decision.nextAttempts,
      maxAttempts: job.maxAttempts,
      code: decision.status === "FAILED" ? "JOB_ATTEMPTS_EXHAUSTED" : "EXPIRED_LEASE_RECOVERED",
    });
  }

  // PENDING que nunca mais seria reivindicado (claim exige attempts < max_attempts).
  const exhaustedPending = await db
    .select({ id: runtimeJobs.id, attempts: runtimeJobs.attempts, maxAttempts: runtimeJobs.maxAttempts })
    .from(runtimeJobs)
    .where(
      and(userFilter, eq(runtimeJobs.status, "PENDING"), sql`${runtimeJobs.attempts} >= ${runtimeJobs.maxAttempts}`)
    )
    .limit(limit);

  for (const job of exhaustedPending) {
    const [updated] = await db
      .update(runtimeJobs)
      .set({
        status: "FAILED",
        lastError: sanitizeError(
          `JOB_ATTEMPTS_EXHAUSTED: ${job.attempts}/${job.maxAttempts} tentativas sem execução`,
          "JOB_ATTEMPTS_EXHAUSTED"
        ),
        lockedAt: null,
        lockToken: null,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(runtimeJobs.id, job.id),
          eq(runtimeJobs.status, "PENDING"),
          sql`${runtimeJobs.attempts} >= ${runtimeJobs.maxAttempts}`
        )
      )
      .returning({ id: runtimeJobs.id });
    if (!updated) continue;
    items.push({
      jobId: updated.id,
      status: "FAILED",
      attempts: job.attempts,
      maxAttempts: job.maxAttempts,
      code: "JOB_ATTEMPTS_EXHAUSTED",
    });
  }

  const [staleRow] = await db
    .select({
      count: sql<number>`count(*)`,
      oldest: sql<Date | null>`min(${runtimeJobs.availableAt})`,
    })
    .from(runtimeJobs)
    .where(
      and(
        userFilter,
        eq(runtimeJobs.status, "PENDING"),
        sql`${runtimeJobs.availableAt} <= ${stalePendingBefore}`
      )
    );

  const staleCount = Number((staleRow as { count?: unknown } | undefined)?.count ?? 0);
  return {
    checkedAt: now.toISOString(),
    recovered: items.filter((item) => item.status === "PENDING"),
    failed: items.filter((item) => item.status === "FAILED"),
    stalePending: {
      count: Number.isFinite(staleCount) && staleCount > 0 ? Math.floor(staleCount) : 0,
      oldestAvailableAt: asIso((staleRow as { oldest?: unknown } | undefined)?.oldest),
    },
    items,
  };
}

/**
 * Reenfileira UM job para retomada explícita da missão ("Retomar missão").
 * - Só age em jobs do próprio usuário.
 * - RUNNING só é reenfileirado quando o lease expirou (nunca rouba worker vivo).
 * - `attempts` volta a 0: é uma nova decisão humana, não a continuação do
 *   orçamento de tentativas que já falhou (sem isso o claim recusaria o job).
 * - Nunca marca SUCCEEDED: a conclusão continua dependendo da execution.
 */
export async function requeueRuntimeJobForRecovery(
  jobId: string,
  userId: string,
  reason = "MISSION_RECOVERY_REQUEUE"
) {
  const db = getDb();
  const now = new Date();
  const staleBefore = new Date(now.getTime() - RUNTIME_JOB_LEASE_MS);
  const [job] = await db
    .update(runtimeJobs)
    .set({
      status: "PENDING",
      attempts: 0,
      availableAt: now,
      lastError: sanitizeError(reason, "MISSION_RECOVERY_REQUEUE"),
      lockedAt: null,
      lockToken: null,
      completedAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(runtimeJobs.id, jobId),
        eq(runtimeJobs.userId, userId),
        or(
          inArray(runtimeJobs.status, ["PENDING", "WAITING_APPROVAL", "FAILED", "CANCELLED", "SUCCEEDED"]),
          and(
            eq(runtimeJobs.status, "RUNNING"),
            or(isNull(runtimeJobs.lockedAt), lt(runtimeJobs.lockedAt, staleBefore))
          )
        )
      )
    )
    .returning();
  return job ?? null;
}

/** Jobs mais recentes de uma missão (leitura para reconciliação/overview). */
export async function listMissionRuntimeJobs(missionId: string, userId: string, limit = 10) {
  const db = getDb();
  return db
    .select({
      id: runtimeJobs.id,
      executionId: runtimeJobs.executionId,
      status: runtimeJobs.status,
      kind: runtimeJobs.kind,
      attempts: runtimeJobs.attempts,
      maxAttempts: runtimeJobs.maxAttempts,
      availableAt: runtimeJobs.availableAt,
      lockedAt: runtimeJobs.lockedAt,
      lastError: runtimeJobs.lastError,
      updatedAt: runtimeJobs.updatedAt,
      completedAt: runtimeJobs.completedAt,
    })
    .from(runtimeJobs)
    .where(and(eq(runtimeJobs.missionId, missionId), eq(runtimeJobs.userId, userId)))
    .orderBy(desc(runtimeJobs.updatedAt))
    .limit(Math.max(1, Math.min(50, limit)));
}

export function parseRuntimeJobPayload(raw: unknown): RuntimeJobPayload {
  return asPayload(raw);
}
