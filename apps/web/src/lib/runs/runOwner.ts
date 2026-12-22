/**
 * DONO DO RUN (PR-2 da auditoria, F1) — lease de worker sem migration:
 * o dono vive em `budget.owner` (jsonb já existente), escrito por CAS
 * (`updateRunBudgetCas`) sem evento no log — claim/heartbeat não poluem
 * `run_events` nem avançam seq/epoch/updated_at.
 *
 * Modelo de lease: quem detém o lease renova com heartbeat antes de
 * expirar; lease expirado = worker presumido morto, outro pode assumir
 * (attempt++) e o reaper pode fechar um run `running` órfão com
 * `run_failed` reason `worker_lost`. Run em espera (waiting_user/
 * waiting_approval) ou takeover NUNCA é stale nem reapado: quem espera
 * o usuário/aprovação ou está sob controle dele não morreu.
 *
 * Integração (PR-2): passo do computador e retomada claimam o dono
 * ao iniciar e renovam por heartbeat durante loop/passo; leituras de
 * estado (gateView/status/fila/turno do chat) chamam o reaper para
 * `running` órfão não bloquear presença nem despacho.
 */
import { randomUUID } from "node:crypto";
import { isTerminalRunStatus } from "@plutao/domain";
import {
  appendRunEvent,
  RunNotFoundError,
  RunTransitionError,
  StaleRunEpochError,
  type RunRecord,
  type RunStorePort,
} from "./runStore";

/** Duração do lease a cada claim/heartbeat. Heartbeat deve ser bem mais frequente. */
export const RUN_OWNER_LEASE_MS = 60_000;
/** Heartbeat periódico durante loop/passo: bem abaixo do lease (folga p/ retry). */
export const RUN_OWNER_HEARTBEAT_MS = 20_000;
/** Sem dono registrado, `running` sem escrita há mais que isto é órfão. */
export const RUN_STALE_NO_OWNER_MS = 10 * 60_000;

const WORKER_ID_KEY = Symbol.for("plutao.runOwner.workerId");

/**
 * Identidade do worker DESTE processo: pid + uuid, gerada uma vez.
 * Passos/retomadas do mesmo processo renovam o próprio lease (a
 * exclusão dentro do processo já é do claim de turno/retomada e do
 * build por conversa); outra instância/processo tem workerId
 * diferente e esbarra em owned_by_other enquanto o lease vale.
 */
export function getProcessWorkerId(): string {
  const holder = globalThis as Record<symbol, unknown>;
  const existing = holder[WORKER_ID_KEY];
  if (typeof existing === "string" && existing) return existing;
  const workerId = `worker:${process.pid}:${randomUUID()}`;
  holder[WORKER_ID_KEY] = workerId;
  return workerId;
}

const MAX_CAS_ATTEMPTS = 8; // conflito = reler e reavaliar elegibilidade

export interface RunOwner {
  workerId: string;
  /** ISO 8601 (jsonb não tem Date; string é a forma persistida). */
  heartbeatAt: string;
  /** ISO 8601; lease vale enquanto leaseExpiresAt > now. */
  leaseExpiresAt: string;
  /** 1 no primeiro dono; ++ a cada troca de dono (reclaim pós-expiração). */
  attempt: number;
}

/**
 * Lê o dono do budget. Owner malformado (shape inesperado, data
 * inválida) conta como SEM dono: só este módulo escreve `budget.owner`,
 * e tratar corrupção como ausência mantém o caminho de recuperação
 * (claim/reaper) aberto em vez de travar o run para sempre.
 */
export function parseRunOwner(budget: Record<string, unknown>): RunOwner | null {
  const raw = budget.owner;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { workerId, heartbeatAt, leaseExpiresAt, attempt } = raw as Record<
    string,
    unknown
  >;
  if (typeof workerId !== "string" || workerId.trim() === "") return null;
  if (typeof heartbeatAt !== "string" || Number.isNaN(Date.parse(heartbeatAt))) {
    return null;
  }
  if (
    typeof leaseExpiresAt !== "string" ||
    Number.isNaN(Date.parse(leaseExpiresAt))
  ) {
    return null;
  }
  if (typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 1) {
    return null;
  }
  return { workerId, heartbeatAt, leaseExpiresAt, attempt };
}

export function getRunOwner(run: RunRecord): RunOwner | null {
  return parseRunOwner(run.budget);
}

function leaseExpired(owner: RunOwner, now: Date): boolean {
  return Date.parse(owner.leaseExpiresAt) <= now.getTime();
}

function assertWorkerId(workerId: string): void {
  if (!workerId || workerId.trim() === "") {
    throw new Error("workerId vazio não pode deter o lease de um run");
  }
}

/** CAS do budget com o novo dono, preservando as demais chaves do budget. */
async function writeOwner(
  store: RunStorePort,
  run: RunRecord,
  owner: RunOwner
): Promise<{ ok: true; run: RunRecord } | { ok: false }> {
  const budget = { ...run.budget, owner: { ...owner } };
  const result = await store.updateRunBudgetCas({
    runId: run.id,
    expectedEpoch: run.epoch,
    expectedLastSeq: run.lastSeq,
    expectedBudget: run.budget,
    budget,
  });
  return result.updated ? { ok: true, run: { ...run, budget } } : { ok: false };
}

export type ClaimRunOwnershipResult =
  | { claimed: true; owner: RunOwner; run: RunRecord }
  | {
      claimed: false;
      reason: "owned_by_other" | "terminal" | "conflict";
      owner: RunOwner | null;
    };

/**
 * Assume o lease do run. Só vence se: sem dono, dono é o próprio
 * worker (renova, attempt igual) ou lease do dono anterior expirou
 * (attempt++). Dono vigente de outro worker → claimed:false, nada
 * escrito. Run terminal não tem dono. Run inexistente lança
 * RunNotFoundError (falha fechada, como o append).
 *
 * Concorrência: o CAS sobre o budget garante um vencedor; o perdedor
 * relê, vê o dono vigente e devolve owned_by_other.
 */
export async function claimRunOwnership(
  store: RunStorePort,
  runId: string,
  workerId: string,
  now: Date,
  options?: { leaseMs?: number }
): Promise<ClaimRunOwnershipResult> {
  assertWorkerId(workerId);
  const leaseMs = options?.leaseMs ?? RUN_OWNER_LEASE_MS;
  let lastOwner: RunOwner | null = null;
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const run = await store.getRun(runId);
    if (!run) throw new RunNotFoundError(runId);
    const owner = getRunOwner(run);
    lastOwner = owner;
    if (isTerminalRunStatus(run.status)) {
      return { claimed: false, reason: "terminal", owner };
    }
    if (owner && owner.workerId !== workerId && !leaseExpired(owner, now)) {
      return { claimed: false, reason: "owned_by_other", owner };
    }
    const next: RunOwner = {
      workerId,
      heartbeatAt: now.toISOString(),
      leaseExpiresAt: new Date(now.getTime() + leaseMs).toISOString(),
      attempt: !owner ? 1 : owner.workerId === workerId ? owner.attempt : owner.attempt + 1,
    };
    const written = await writeOwner(store, run, next);
    if (written.ok) return { claimed: true, owner: next, run: written.run };
    // Conflito: outra escrita mexeu no budget/seq — relê e reavalia.
  }
  return { claimed: false, reason: "conflict", owner: lastOwner };
}

export type HeartbeatRunOwnershipResult =
  | { renewed: true; owner: RunOwner; run: RunRecord }
  | {
      renewed: false;
      reason: "no_owner" | "not_owner" | "lease_expired" | "terminal" | "conflict";
      owner: RunOwner | null;
    };

/**
 * Renova o lease SÓ do dono vigente: sem dono, dono outro ou lease já
 * expirado → renewed:false e nada escrito (quem perdeu o lease tem de
 * reclamar via claim, que é onde attempt/posse são reavaliados).
 */
export async function heartbeatRunOwnership(
  store: RunStorePort,
  runId: string,
  workerId: string,
  now: Date,
  options?: { leaseMs?: number }
): Promise<HeartbeatRunOwnershipResult> {
  assertWorkerId(workerId);
  const leaseMs = options?.leaseMs ?? RUN_OWNER_LEASE_MS;
  let lastOwner: RunOwner | null = null;
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const run = await store.getRun(runId);
    if (!run) throw new RunNotFoundError(runId);
    const owner = getRunOwner(run);
    lastOwner = owner;
    if (isTerminalRunStatus(run.status)) {
      return { renewed: false, reason: "terminal", owner };
    }
    if (!owner) return { renewed: false, reason: "no_owner", owner: null };
    if (owner.workerId !== workerId) {
      return { renewed: false, reason: "not_owner", owner };
    }
    if (leaseExpired(owner, now)) {
      return { renewed: false, reason: "lease_expired", owner };
    }
    const next: RunOwner = {
      ...owner,
      heartbeatAt: now.toISOString(),
      leaseExpiresAt: new Date(now.getTime() + leaseMs).toISOString(),
    };
    const written = await writeOwner(store, run, next);
    if (written.ok) return { renewed: true, owner: next, run: written.run };
  }
  return { renewed: false, reason: "conflict", owner: lastOwner };
}

/**
 * Heartbeat periódico do dono durante loop/passo longo: renova a cada
 * RUN_OWNER_HEARTBEAT_MS (< lease). Devolve o stop — quem chama limpa
 * SEMPRE (finally), inclusive em erro/retorno antecipado. Falha
 * transitória não derruba a execução: o próximo tick tenta de novo
 * dentro da folga do lease. Lease perdido/terminal encerra o timer
 * (renovar não é mais possível nem útil). Timer com unref: heartbeat
 * nunca segura o processo vivo sozinho.
 */
export function startRunOwnershipHeartbeat(
  store: RunStorePort,
  runId: string,
  workerId: string,
  options?: { intervalMs?: number }
): () => void {
  const intervalMs = options?.intervalMs ?? RUN_OWNER_HEARTBEAT_MS;
  let stopped = false;
  const timer = setInterval(() => {
    void heartbeatRunOwnership(store, runId, workerId, new Date())
      .then((result) => {
        if (
          !result.renewed &&
          (result.reason === "not_owner" ||
            result.reason === "terminal" ||
            result.reason === "no_owner" ||
            result.reason === "lease_expired")
        ) {
          stop();
        }
      })
      .catch(() => undefined); // transitório: próximo tick dentro do lease
  }, intervalMs);
  timer.unref?.();
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
  return stop;
}

/**
 * Run órfão: `running` com lease expirado E sem escrita há mais de um
 * lease (updatedAt), ou `running` sem dono e sem escrita há mais de
 * 10 min. A graça do updatedAt protege a transição waiting→running
 * (gate resolvido/expirado): o lease venceu durante a espera, mas a
 * retomada tem um lease inteiro para claimar antes de o reaper
 * fechar o run que ela está prestes a assumir. Worker vivo renova o
 * lease por heartbeat, então lease expirado + escrita velha = morto.
 * Qualquer outro status — waiting_*, takeover, queued, terminal —
 * nunca é stale.
 */
export function isRunStale(run: RunRecord, now: Date): boolean {
  if (run.status !== "running") return false;
  const owner = getRunOwner(run);
  if (owner) {
    return (
      leaseExpired(owner, now) &&
      now.getTime() - run.updatedAt.getTime() > RUN_OWNER_LEASE_MS
    );
  }
  return now.getTime() - run.updatedAt.getTime() > RUN_STALE_NO_OWNER_MS;
}

export type ReapStaleRunResult =
  | { reaped: true; duplicate: boolean; run: RunRecord }
  | {
      reaped: false;
      reason: "not_stale" | "not_found" | "state_changed";
      run: RunRecord | null;
    };

/**
 * Fecha um run órfão com `run_failed` reason `worker_lost`. Relê o run
 * e reavalia stale sobre o estado fresco (heartbeat que chegou depois
 * do snapshot salva o run); waiting/takeover nunca são tocados porque
 * nunca são stale. Idempotente: a chave `reap:<runId>:<lastSeq>` faz
 * reapers concorrentes gerarem um único evento (o segundo recebe
 * duplicate:true), e uma chamada posterior vê o run já terminal.
 * Corrida em que o run muda de estado no meio (completou, época subiu)
 * devolve state_changed em vez de lançar — varredura de reaper não
 * pode quebrar por um run que se resolveu sozinho.
 */
export async function reapStaleRun(
  store: RunStorePort,
  run: RunRecord,
  now: Date
): Promise<ReapStaleRunResult> {
  const fresh = await store.getRun(run.id);
  if (!fresh) return { reaped: false, reason: "not_found", run: null };
  if (!isRunStale(fresh, now)) {
    return { reaped: false, reason: "not_stale", run: fresh };
  }
  const owner = getRunOwner(fresh);
  try {
    const result = await appendRunEvent(store, {
      runId: fresh.id,
      epoch: fresh.epoch,
      type: "run_failed",
      actor: "harness",
      payload: {
        reason: "worker_lost",
        ownerWorkerId: owner?.workerId ?? null,
        attempt: owner?.attempt ?? null,
        leaseExpiresAt: owner?.leaseExpiresAt ?? null,
      },
      idempotencyKey: `reap:${fresh.id}:${fresh.lastSeq}`,
    });
    return { reaped: true, duplicate: result.duplicate, run: result.run };
  } catch (err) {
    if (err instanceof RunTransitionError || err instanceof StaleRunEpochError) {
      const current = await store.getRun(run.id);
      return { reaped: false, reason: "state_changed", run: current };
    }
    throw err; // falha fechada: erro de escrita lança
  }
}
