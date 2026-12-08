import { eq, sql } from "drizzle-orm";
import { runtimeJobs } from "@plutao/db";
import { getDb } from "@/lib/db";
import { RUNTIME_JOB_LEASE_MS, RUNTIME_JOB_STALE_PENDING_MS } from "./durableJobs";

export type RuntimeJobHealth = {
  checkedAt: string;
  counts: {
    pending: number;
    running: number;
    waitingApproval: number;
    succeeded: number;
    failed: number;
    cancelled: number;
  };
  expiredRunningLeases: number;
  /** PENDING elegível há mais que RUNTIME_JOB_STALE_PENDING_MS sem claim. */
  stalePending: number;
  oldestPendingAt: string | null;
  oldestRunningAt: string | null;
  oldestWaitingApprovalAt: string | null;
  /**
   * Última vez que o pipeline do worker tocou um job deste escopo (claim,
   * renovação de lease, conclusão, retry, continuação ou recuperação).
   * Null = o worker nunca tocou nenhum job aqui.
   *
   * Limitação honesta: um dreno que não encontra jobs não deixa rastro em
   * `runtime_jobs`, então isto mede "última atividade sobre jobs", não
   * "última invocação do cron". O Cockpit só alarma quando HÁ trabalho
   * pendente/travado sem atividade — fila vazia sem atividade é saudável.
   */
  lastActivityAt: string | null;
  /** Última conclusão com status SUCCEEDED. Null = nenhum job concluído ainda. */
  lastSucceededAt: string | null;
  /**
   * Estado efetivo do acionador por wake no servidor que respondeu.
   * Opcional: respostas antigas não trazem o campo.
   * `wakeEnabled` é false quando RUNTIME_WORKER_QUEUE_ENABLED não está
   * "true" ou VERCEL_ENV não é "production" — o mesmo gate de
   * `publishRuntimeWorkerWake`. É o caso do reteste de 08/12: missão
   * PENDING 14 min sem claim, com o wake da #234 incapaz de disparar.
   * São booleanos de configuração, nunca segredos.
   */
  trigger?: {
    wakeEnabled: boolean;
    queueEnabled: boolean;
    vercelEnv: string | null;
  };
};

type RuntimeJobHealthRow = {
  pending: unknown;
  running: unknown;
  waitingApproval: unknown;
  succeeded: unknown;
  failed: unknown;
  cancelled: unknown;
  expiredRunningLeases: unknown;
  stalePending: unknown;
  oldestPendingAt: unknown;
  oldestRunningAt: unknown;
  oldestWaitingApprovalAt: unknown;
  lastActivityAt: unknown;
  lastSucceededAt: unknown;
};

function asCount(value: unknown) {
  const count = Number(value ?? 0);
  return Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
}

function asIsoOrNull(value: unknown) {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function normalizeRuntimeJobHealth(
  row: RuntimeJobHealthRow | null | undefined,
  checkedAt: Date
): RuntimeJobHealth {
  return {
    checkedAt: checkedAt.toISOString(),
    counts: {
      pending: asCount(row?.pending),
      running: asCount(row?.running),
      waitingApproval: asCount(row?.waitingApproval),
      succeeded: asCount(row?.succeeded),
      failed: asCount(row?.failed),
      cancelled: asCount(row?.cancelled),
    },
    expiredRunningLeases: asCount(row?.expiredRunningLeases),
    stalePending: asCount(row?.stalePending),
    oldestPendingAt: asIsoOrNull(row?.oldestPendingAt),
    oldestRunningAt: asIsoOrNull(row?.oldestRunningAt),
    oldestWaitingApprovalAt: asIsoOrNull(row?.oldestWaitingApprovalAt),
    lastActivityAt: asIsoOrNull(row?.lastActivityAt),
    lastSucceededAt: asIsoOrNull(row?.lastSucceededAt),
  };
}

/**
 * Agregados da fila, compartilhados pela visão global (cron health probe) e
 * pela visão por usuário (Cockpit). Uma única definição evita divergência
 * entre as duas leituras.
 */
function runtimeJobHealthColumns(staleBefore: Date, stalePendingBefore: Date) {
  return {
    pending: sql<number>`count(*) FILTER (WHERE ${runtimeJobs.status} = 'PENDING')`,
    running: sql<number>`count(*) FILTER (WHERE ${runtimeJobs.status} = 'RUNNING')`,
    waitingApproval: sql<number>`count(*) FILTER (WHERE ${runtimeJobs.status} = 'WAITING_APPROVAL')`,
    succeeded: sql<number>`count(*) FILTER (WHERE ${runtimeJobs.status} = 'SUCCEEDED')`,
    failed: sql<number>`count(*) FILTER (WHERE ${runtimeJobs.status} = 'FAILED')`,
    cancelled: sql<number>`count(*) FILTER (WHERE ${runtimeJobs.status} = 'CANCELLED')`,
    expiredRunningLeases: sql<number>`count(*) FILTER (
      WHERE ${runtimeJobs.status} = 'RUNNING'
        AND ${runtimeJobs.lockedAt} IS NOT NULL
        AND ${runtimeJobs.lockedAt} < ${staleBefore}
    )`,
    stalePending: sql<number>`count(*) FILTER (
      WHERE ${runtimeJobs.status} = 'PENDING'
        AND ${runtimeJobs.availableAt} < ${stalePendingBefore}
    )`,
    oldestPendingAt: sql<Date | null>`min(${runtimeJobs.availableAt}) FILTER (WHERE ${runtimeJobs.status} = 'PENDING')`,
    oldestRunningAt: sql<Date | null>`min(${runtimeJobs.lockedAt}) FILTER (WHERE ${runtimeJobs.status} = 'RUNNING')`,
    oldestWaitingApprovalAt: sql<Date | null>`min(${runtimeJobs.updatedAt}) FILTER (WHERE ${runtimeJobs.status} = 'WAITING_APPROVAL')`,
    // updatedAt > createdAt: o job foi modificado após a criação. Todo toque
    // do worker (claim, lease, conclusão, retry, continuação, aprovação,
    // recuperação) grava updatedAt; o insert grava updatedAt = createdAt.
    lastActivityAt: sql<Date | null>`max(${runtimeJobs.updatedAt}) FILTER (WHERE ${runtimeJobs.updatedAt} > ${runtimeJobs.createdAt})`,
    lastSucceededAt: sql<Date | null>`max(${runtimeJobs.completedAt}) FILTER (WHERE ${runtimeJobs.status} = 'SUCCEEDED')`,
  };
}

/**
 * Estado efetivo do acionador por wake, espelhando o gate de
 * `publishRuntimeWorkerWake` (workerQueue.ts): o wake só dispara quando
 * VERCEL_ENV é "production" E RUNTIME_WORKER_QUEUE_ENABLED é "true".
 * Lido do ambiente do servidor que responde — é o próprio app relatando
 * sua configuração efetiva ao usuário autenticado, sem expor segredos.
 */
export function getWorkerTriggerState(): NonNullable<RuntimeJobHealth["trigger"]> {
  const queueEnabled = process.env.RUNTIME_WORKER_QUEUE_ENABLED === "true";
  const vercelEnv = process.env.VERCEL_ENV ?? null;
  return { wakeEnabled: queueEnabled && vercelEnv === "production", queueEnabled, vercelEnv };
}

/**
 * Read-only operational view of the durable queue (global).
 * Used by cron health probe with CRON_SECRET.
 */
export async function getRuntimeJobHealth(checkedAt = new Date()): Promise<RuntimeJobHealth> {
  const staleBefore = new Date(checkedAt.getTime() - RUNTIME_JOB_LEASE_MS);
  const stalePendingBefore = new Date(checkedAt.getTime() - RUNTIME_JOB_STALE_PENDING_MS);
  const [row] = await getDb()
    .select(runtimeJobHealthColumns(staleBefore, stalePendingBefore))
    .from(runtimeJobs);

  return {
    ...normalizeRuntimeJobHealth(row as RuntimeJobHealthRow | undefined, checkedAt),
    trigger: getWorkerTriggerState(),
  };
}

/**
 * User-scoped queue view for the Cockpit panel.
 * Only aggregates jobs owned by this user — no cross-tenant leakage.
 */
export async function getUserRuntimeJobHealth(
  userId: string,
  checkedAt = new Date()
): Promise<RuntimeJobHealth> {
  const staleBefore = new Date(checkedAt.getTime() - RUNTIME_JOB_LEASE_MS);
  const stalePendingBefore = new Date(checkedAt.getTime() - RUNTIME_JOB_STALE_PENDING_MS);
  const [row] = await getDb()
    .select(runtimeJobHealthColumns(staleBefore, stalePendingBefore))
    .from(runtimeJobs)
    .where(eq(runtimeJobs.userId, userId));

  return {
    ...normalizeRuntimeJobHealth(row as RuntimeJobHealthRow | undefined, checkedAt),
    trigger: getWorkerTriggerState(),
  };
}
