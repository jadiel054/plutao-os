/**
 * Reconciliação missão ↔ fila durável.
 *
 * Função PURA: recebe o que já foi lido do banco (missão, execution mais recente
 * e jobs) e diz se o estado é consistente, qual é o código da inconsistência e
 * se ela pode ser resolvida reenfileirando. Nada aqui grava, conclui ou declara
 * sucesso — é o diagnóstico que o Cockpit e o endpoint de recuperação usam.
 *
 * Invariantes verificadas:
 *  - missão terminal → nada a retomar (TERMINAL, consistente);
 *  - missão iniciada (UNDERSTANDING/PLANNING/EXECUTING/VERIFYING/CORRECTING/
 *    BLOCKED) precisa de UM job ativo (PENDING, RUNNING ou WAITING_APPROVAL);
 *  - RUNNING com lease expirado não é "ativo": é STALE_RUNNING_JOB;
 *  - PENDING antigo sem claim é STALE_PENDING_JOB;
 *  - job terminal (FAILED/CANCELLED/SUCCEEDED) com execution aberta é
 *    DEAD_JOB_WITH_OPEN_EXECUTION;
 *  - execution COMPLETED com missão aberta não se "retoma" automaticamente:
 *    exige verificação de DoD (EXECUTION_COMPLETED_MISSION_OPEN).
 */

import { RUNTIME_JOB_LEASE_MS, RUNTIME_JOB_STALE_PENDING_MS } from "./durableJobs";

export const MISSION_RUNTIME_STATES = [
  "TERMINAL",
  "NOT_STARTED",
  "ACTIVE_JOB",
  "STALE_RUNNING_JOB",
  "STALE_PENDING_JOB",
  "EXECUTING_WITHOUT_ACTIVE_JOB",
  "DEAD_JOB_WITH_OPEN_EXECUTION",
  "EXECUTION_TERMINAL_MISSION_OPEN",
  "EXECUTION_COMPLETED_MISSION_OPEN",
] as const;

export type MissionRuntimeState = (typeof MISSION_RUNTIME_STATES)[number];

export type MissionRuntimeJobInput = {
  id: string;
  status: string;
  attempts?: number;
  maxAttempts?: number;
  availableAt?: string | Date | null;
  lockedAt?: string | Date | null;
  updatedAt?: string | Date | null;
};

export type MissionRuntimeExecutionInput = {
  id: string;
  status: string;
  updatedAt?: string | Date | null;
};

export type MissionRuntimeInput = {
  missionStatus: string;
  execution?: MissionRuntimeExecutionInput | null;
  jobs?: MissionRuntimeJobInput[];
  now?: Date;
  leaseMs?: number;
  stalePendingMs?: number;
};

export type MissionRuntimeConsistency = {
  state: MissionRuntimeState;
  consistent: boolean;
  canRecover: boolean;
  /** Código estável (usado na UI e na resposta do endpoint de recuperação). */
  code: string;
  /** Explicação curta em pt-BR, pronta para a UI. */
  message: string;
  jobId: string | null;
  jobStatus: string | null;
  executionId: string | null;
  executionStatus: string | null;
};

const MISSION_TERMINAL = new Set(["COMPLETED", "INCONCLUSIVE", "CANCELLED", "FAILED"]);
const MISSION_STARTED = new Set([
  "UNDERSTANDING",
  "PLANNING",
  "EXECUTING",
  "VERIFYING",
  "CORRECTING",
  "BLOCKED",
]);
const ACTIVE_JOB_STATUSES = new Set(["PENDING", "RUNNING", "WAITING_APPROVAL"]);
const EXECUTION_TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

function toMs(value: unknown): number | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  const ms = date.getTime();
  return Number.isNaN(ms) ? null : ms;
}

export function assessMissionRuntimeConsistency(input: MissionRuntimeInput): MissionRuntimeConsistency {
  const now = input.now ?? new Date();
  const leaseMs = input.leaseMs ?? RUNTIME_JOB_LEASE_MS;
  const stalePendingMs = input.stalePendingMs ?? RUNTIME_JOB_STALE_PENDING_MS;
  const missionStatus = String(input.missionStatus ?? "").toUpperCase();
  const execution = input.execution ?? null;
  const executionStatus = execution ? String(execution.status ?? "").toUpperCase() : null;
  // O chamador já ordena por updatedAt desc; o mais recente é o primeiro.
  const jobs = Array.isArray(input.jobs) ? input.jobs : [];
  const latestJob = jobs[0] ?? null;
  const latestJobStatus = latestJob ? String(latestJob.status ?? "").toUpperCase() : null;
  const activeJob = jobs.find((job) => ACTIVE_JOB_STATUSES.has(String(job.status ?? "").toUpperCase())) ?? null;
  const activeJobStatus = activeJob ? String(activeJob.status ?? "").toUpperCase() : null;

  const base = {
    jobId: latestJob?.id ?? null,
    jobStatus: latestJobStatus,
    executionId: execution?.id ?? null,
    executionStatus,
  };

  if (MISSION_TERMINAL.has(missionStatus)) {
    return {
      ...base,
      state: "TERMINAL",
      consistent: true,
      canRecover: false,
      code: "MISSION_TERMINAL",
      message: "Missão finalizada: não há execução a retomar.",
    };
  }

  if (missionStatus === "CREATED" && !execution) {
    return {
      ...base,
      state: "NOT_STARTED",
      consistent: true,
      canRecover: false,
      code: "MISSION_NOT_STARTED",
      message: "Missão criada e ainda não enfileirada.",
    };
  }

  if (!execution) {
    return {
      ...base,
      state: "EXECUTING_WITHOUT_ACTIVE_JOB",
      consistent: false,
      canRecover: true,
      code: "MISSION_EXECUTING_WITHOUT_EXECUTION",
      message: "A missão está em andamento, mas não há execution nem job na fila.",
    };
  }

  if (activeJob) {
    if (activeJobStatus === "RUNNING") {
      const lockedAt = toMs(activeJob.lockedAt);
      const expired = lockedAt === null || now.getTime() - lockedAt > leaseMs;
      if (expired) {
        return {
          ...base,
          state: "STALE_RUNNING_JOB",
          consistent: false,
          canRecover: true,
          code: "MISSION_STALE_RUNNING_JOB",
          message: "O job está RUNNING com lease expirado: nenhum worker o está renovando.",
        };
      }
    }
    if (activeJobStatus === "PENDING") {
      const availableAt = toMs(activeJob.availableAt);
      if (availableAt !== null && now.getTime() - availableAt > stalePendingMs) {
        return {
          ...base,
          state: "STALE_PENDING_JOB",
          consistent: false,
          canRecover: true,
          code: "MISSION_STALE_PENDING_JOB",
          message: "O job está PENDING há tempo demais sem ser reivindicado por nenhum worker.",
        };
      }
    }
    return {
      ...base,
      state: "ACTIVE_JOB",
      consistent: true,
      canRecover: false,
      code: "MISSION_ACTIVE_JOB",
      message: "Job ativo na fila: o worker é quem conduz a execução.",
    };
  }

  if (executionStatus && EXECUTION_TERMINAL.has(executionStatus)) {
    if (executionStatus === "COMPLETED") {
      return {
        ...base,
        state: "EXECUTION_COMPLETED_MISSION_OPEN",
        consistent: false,
        canRecover: false,
        code: "MISSION_EXECUTION_COMPLETED_MISSION_OPEN",
        message: "A execution terminou COMPLETED, mas a missão continua aberta: verifique o DoD.",
      };
    }
    return {
      ...base,
      state: "EXECUTION_TERMINAL_MISSION_OPEN",
      consistent: false,
      canRecover: true,
      code: "MISSION_EXECUTION_TERMINAL_MISSION_OPEN",
      message: `A execution terminou ${executionStatus} e a missão continua aberta: é possível retomar com uma nova execution.`,
    };
  }

  if (latestJob && latestJobStatus && !ACTIVE_JOB_STATUSES.has(latestJobStatus)) {
    return {
      ...base,
      state: "DEAD_JOB_WITH_OPEN_EXECUTION",
      consistent: false,
      canRecover: true,
      code: "MISSION_DEAD_JOB_WITH_OPEN_EXECUTION",
      message: `O job mais recente terminou ${latestJobStatus}, mas a execution continua ${executionStatus ?? "aberta"}.`,
    };
  }

  if (!MISSION_STARTED.has(missionStatus)) {
    return {
      ...base,
      state: "NOT_STARTED",
      consistent: true,
      canRecover: false,
      code: "MISSION_NOT_STARTED",
      message: "Missão sem execução ativa.",
    };
  }

  return {
    ...base,
    state: "EXECUTING_WITHOUT_ACTIVE_JOB",
    consistent: false,
    canRecover: true,
    code: "MISSION_EXECUTING_WITHOUT_ACTIVE_JOB",
    message: "A missão está em andamento, mas não há job ativo na fila.",
  };
}

export type MissionRecoveryPlan =
  | { action: "requeue_job"; jobId: string; reason: string }
  | { action: "enqueue"; reason: string }
  | { action: "none"; reason: string };

/**
 * O que o “Retomar missão” deve fazer. Nunca retorna "concluir": reenfileirar
 * é a única ação possível aqui.
 */
export function planMissionRecovery(consistency: MissionRuntimeConsistency): MissionRecoveryPlan {
  if (!consistency.consistent && consistency.canRecover) {
    switch (consistency.state) {
      case "STALE_RUNNING_JOB":
      case "STALE_PENDING_JOB":
      case "DEAD_JOB_WITH_OPEN_EXECUTION":
        if (consistency.jobId) {
          return {
            action: "requeue_job",
            jobId: consistency.jobId,
            reason: `MISSION_RECOVERY_REQUEUE:${consistency.code}`,
          };
        }
        return { action: "enqueue", reason: consistency.code };
      case "EXECUTING_WITHOUT_ACTIVE_JOB":
        if (consistency.jobId) {
          return {
            action: "requeue_job",
            jobId: consistency.jobId,
            reason: `MISSION_RECOVERY_REQUEUE:${consistency.code}`,
          };
        }
        return { action: "enqueue", reason: consistency.code };
      case "EXECUTION_TERMINAL_MISSION_OPEN":
        return { action: "enqueue", reason: consistency.code };
      default:
        return { action: "none", reason: consistency.code };
    }
  }
  return { action: "none", reason: consistency.code };
}
