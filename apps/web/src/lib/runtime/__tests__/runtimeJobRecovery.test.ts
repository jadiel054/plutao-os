import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Recuperação de jobs presos (durableJobs.recoverStuckRuntimeJobs).
 * O banco é um fake fiel ao encadeamento do Drizzle (select/update/returning).
 */

type Patch = Record<string, unknown>;
type UpdateResult = { returning: () => Promise<unknown[]>; then: unknown };

const state = vi.hoisted(() => ({
  selectResults: [] as unknown[][],
  updateResults: [] as unknown[][],
  patches: [] as Patch[],
}));

vi.mock("@/lib/db", () => ({ getDb: () => makeDb() }));

import {
  RUNTIME_JOB_LEASE_MS,
  RUNTIME_JOB_STALE_PENDING_MS,
  decideExpiredLeaseAction,
  recoverStuckRuntimeJobs,
  requeueRuntimeJobForRecovery,
} from "../durableJobs";
import { RECOVERED_EXPIRED_LEASE_ERROR } from "../runtimeJobErrors";

function chain(result: unknown) {
  const promise = Promise.resolve(result);
  const builder: Record<string, unknown> = {};
  const passthrough = () => builder;
  Object.assign(builder, {
    from: passthrough,
    where: passthrough,
    orderBy: passthrough,
    limit: passthrough,
    then: (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => promise.then(res, rej),
    catch: (rej?: (e: unknown) => unknown) => promise.catch(rej),
    finally: (fn?: () => void) => promise.finally(fn),
  });
  return builder;
}

function makeDb() {
  return {
    select: () => {
      const result = state.selectResults.shift() ?? [];
      return chain(result);
    },
    update: () => ({
      set: (patch: Patch) => {
        state.patches.push(patch);
        const result = state.updateResults.shift() ?? [];
        const builder = {
          where: () => builder,
          returning: async () => result,
          then: (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
            Promise.resolve(result).then(res, rej),
        };
        return builder;
      },
    }),
  } as unknown as UpdateResult;
}

const NOW = new Date("2026-11-29T12:00:00.000Z");
const EXPIRED_LOCK = new Date(NOW.getTime() - RUNTIME_JOB_LEASE_MS - 60_000);

function expiredJob(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "job-expired",
    attempts: 2,
    maxAttempts: 5,
    lockToken: "tok-1",
    ...overrides,
  };
}

describe("decideExpiredLeaseAction", () => {
  it("devolve o job à fila com incremento de tentativa quando há orçamento", () => {
    expect(decideExpiredLeaseAction({ attempts: 2, maxAttempts: 5 })).toMatchObject({
      status: "PENDING",
      nextAttempts: 3,
    });
  });

  it("marca FAILED quando a próxima tentativa estoura o teto", () => {
    const decision = decideExpiredLeaseAction({ attempts: 4, maxAttempts: 5 });
    expect(decision.status).toBe("FAILED");
    expect(decision.nextAttempts).toBe(5);
    expect(decision.reason).toContain("JOB_ATTEMPTS_EXHAUSTED");
  });

  it("normaliza entradas inválidas sem gerar NaN", () => {
    const decision = decideExpiredLeaseAction({ attempts: Number.NaN, maxAttempts: 0 });
    expect(decision.nextAttempts).toBe(1);
    expect(decision.status).toBe("FAILED");
  });
});

describe("recoverStuckRuntimeJobs", () => {
  beforeEach(() => {
    state.selectResults = [];
    state.updateResults = [];
    state.patches = [];
  });

  it("RUNNING com lease expirado volta a PENDING com lock limpo e tentativa incrementada", async () => {
    state.selectResults = [
      [expiredJob()],
      [], // PENDING esgotados
      [{ count: 0, oldest: null }], // agregado de PENDING antigos
    ];
    state.updateResults = [[{ id: "job-expired", status: "PENDING", attempts: 3 }]];

    const result = await recoverStuckRuntimeJobs({ now: NOW });

    expect(state.patches[0]).toMatchObject({
      status: "PENDING",
      attempts: 3,
      lockedAt: null,
      lockToken: null,
      completedAt: null,
      availableAt: NOW,
    });
    expect(String(state.patches[0].lastError)).toContain(RECOVERED_EXPIRED_LEASE_ERROR);
    expect(result.recovered).toEqual([
      {
        jobId: "job-expired",
        status: "PENDING",
        attempts: 3,
        maxAttempts: 5,
        code: "EXPIRED_LEASE_RECOVERED",
      },
    ]);
    expect(result.failed).toEqual([]);
  });

  it("lease expirado no teto de tentativas vira FAILED com erro tipado", async () => {
    state.selectResults = [[expiredJob({ attempts: 4, maxAttempts: 5 })], [], [{ count: 0, oldest: null }]];
    state.updateResults = [[{ id: "job-expired", status: "FAILED", attempts: 5 }]];

    const result = await recoverStuckRuntimeJobs({ now: NOW });

    expect(state.patches[0]).toMatchObject({
      status: "FAILED",
      attempts: 5,
      lockedAt: null,
      lockToken: null,
      completedAt: NOW,
    });
    expect(String(state.patches[0].lastError)).toContain("JOB_ATTEMPTS_EXHAUSTED");
    expect(result.failed).toHaveLength(1);
    expect(result.recovered).toHaveLength(0);
  });

  it("não mexe em job cujo lock mudou entre a leitura e o update (CAS)", async () => {
    state.selectResults = [[expiredJob()], [], [{ count: 0, oldest: null }]];
    state.updateResults = [[]]; // returning vazio = condição não bateu

    const result = await recoverStuckRuntimeJobs({ now: NOW });

    expect(result.items).toHaveLength(0);
  });

  it("PENDING que estourou o teto (nunca seria reivindicado) vira FAILED", async () => {
    state.selectResults = [
      [], // nenhum lease expirado
      [{ id: "job-stuck", attempts: 5, maxAttempts: 5 }],
      [{ count: 0, oldest: null }],
    ];
    state.updateResults = [[{ id: "job-stuck" }]];

    const result = await recoverStuckRuntimeJobs({ now: NOW });

    expect(state.patches[0]).toMatchObject({ status: "FAILED", lockedAt: null, lockToken: null });
    expect(String(state.patches[0].lastError)).toContain("JOB_ATTEMPTS_EXHAUSTED");
    expect(result.failed[0]).toMatchObject({ jobId: "job-stuck", code: "JOB_ATTEMPTS_EXHAUSTED" });
  });

  it("reporta PENDING antigo como STALE_PENDING sem alterar o job", async () => {
    state.selectResults = [
      [],
      [],
      [{ count: "3", oldest: new Date(NOW.getTime() - RUNTIME_JOB_STALE_PENDING_MS - 1000) }],
    ];

    const result = await recoverStuckRuntimeJobs({ now: NOW });

    expect(state.patches).toHaveLength(0);
    expect(result.stalePending.count).toBe(3);
    expect(result.stalePending.oldestAvailableAt).toBe(
      new Date(NOW.getTime() - RUNTIME_JOB_STALE_PENDING_MS - 1000).toISOString()
    );
  });

  it("nunca marca SUCCEEDED", async () => {
    state.selectResults = [[expiredJob()], [], [{ count: 0, oldest: null }]];
    state.updateResults = [[{ id: "job-expired", status: "PENDING", attempts: 3 }]];

    await recoverStuckRuntimeJobs({ now: NOW });

    expect(state.patches.every((patch) => patch.status !== "SUCCEEDED")).toBe(true);
  });
});

describe("requeueRuntimeJobForRecovery", () => {
  beforeEach(() => {
    state.selectResults = [];
    state.updateResults = [];
    state.patches = [];
  });

  it("reenfileira com attempts zerado e lock limpo (decisão humana explícita)", async () => {
    state.updateResults = [[{ id: "job-1", status: "PENDING", attempts: 0 }]];

    const job = await requeueRuntimeJobForRecovery("job-1", "user-1", "MISSION_RECOVERY_REQUEUE:TEST");

    expect(job).toMatchObject({ id: "job-1", status: "PENDING" });
    expect(state.patches[0]).toMatchObject({
      status: "PENDING",
      attempts: 0,
      lockedAt: null,
      lockToken: null,
      completedAt: null,
    });
  });

  it("retorna null quando o job não pertence ao usuário ou não é reenfileirável", async () => {
    state.updateResults = [[]];
    expect(await requeueRuntimeJobForRecovery("job-x", "user-1")).toBeNull();
  });
});
