/**
 * PR-2 F1 — dono do run (lease em budget.owner, sem migration):
 * claim CAS com um vencedor, heartbeat só do dono vigente, reclaim
 * pós-expiração com attempt++, reaper fecha running órfão e nunca
 * toca waiting/takeover, idempotência do reaper. Fake fiel.
 */
import { describe, expect, it, vi } from "vitest";
import { appendRunEvent, createRun, openGate, type RunRecord } from "../runStore";
import { FakeRunStore } from "../fakeRunStore";
import {
  claimRunOwnership,
  getProcessWorkerId,
  getRunOwner,
  heartbeatRunOwnership,
  isRunStale,
  reapStaleRun,
  startRunOwnershipHeartbeat,
  RUN_OWNER_HEARTBEAT_MS,
  RUN_OWNER_LEASE_MS,
  RUN_STALE_NO_OWNER_MS,
} from "../runOwner";

async function newRun(store: FakeRunStore, budget?: Record<string, unknown>) {
  return createRun(store, {
    userId: "user-1",
    botId: null,
    conversationId: "conv-1",
    objective: "ver produtos na Kiwify",
    createdBy: "user",
    budget,
  });
}

/** Instante relativo ao updatedAt do run (relógio do fake é próprio). */
function at(run: RunRecord, offsetMs: number): Date {
  return new Date(run.updatedAt.getTime() + offsetMs);
}

describe("claimRunOwnership", () => {
  it("claim concorrente: um vence, outro vê dono vigente; log intacto", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store, { maxSteps: 5 });
    const now = at(run, 0);

    const [a, b] = await Promise.all([
      claimRunOwnership(store, run.id, "worker-a", now),
      claimRunOwnership(store, run.id, "worker-b", now),
    ]);

    const winners = [a, b].filter((r) => r.claimed);
    const losers = [a, b].filter((r) => !r.claimed);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]).toMatchObject({ claimed: false, reason: "owned_by_other" });

    const stored = await store.getRun(run.id);
    const owner = getRunOwner(stored!);
    expect(owner?.workerId).toBe(winners[0].claimed ? winners[0].owner.workerId : null);
    expect(owner?.attempt).toBe(1);
    expect(owner?.leaseExpiresAt).toBe(
      new Date(now.getTime() + RUN_OWNER_LEASE_MS).toISOString()
    );
    // Budget preservado além do owner; claim não gera evento nem avança seq.
    expect(stored!.budget.maxSteps).toBe(5);
    expect(stored!.lastSeq).toBe(run.lastSeq);
    expect(stored!.updatedAt.getTime()).toBe(run.updatedAt.getTime());
    expect(await store.listEvents(run.id)).toHaveLength(1);
  });

  it("mesmo dono re-claim renova sem subir attempt; terminal não tem dono", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);

    const first = await claimRunOwnership(store, run.id, "worker-a", at(run, 0));
    expect(first).toMatchObject({ claimed: true, owner: { attempt: 1 } });
    const again = await claimRunOwnership(store, run.id, "worker-a", at(run, 10_000));
    expect(again).toMatchObject({ claimed: true, owner: { attempt: 1 } });
    if (again.claimed) {
      expect(again.owner.leaseExpiresAt).toBe(
        new Date(at(run, 10_000).getTime() + RUN_OWNER_LEASE_MS).toISOString()
      );
    }

    await appendRunEvent(store, {
      runId: run.id,
      epoch: run.epoch,
      type: "run_failed",
      payload: { reason: "teste" },
    });
    const terminal = await claimRunOwnership(store, run.id, "worker-b", at(run, 20_000));
    expect(terminal).toMatchObject({ claimed: false, reason: "terminal" });
  });

  it("lease expirado: outro worker assume com attempt++; dono velho perde heartbeat", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await claimRunOwnership(store, run.id, "worker-a", at(run, 0));

    const early = await claimRunOwnership(store, run.id, "worker-b", at(run, 30_000));
    expect(early).toMatchObject({ claimed: false, reason: "owned_by_other" });

    const reclaim = await claimRunOwnership(
      store,
      run.id,
      "worker-b",
      at(run, RUN_OWNER_LEASE_MS + 1_000)
    );
    expect(reclaim).toMatchObject({
      claimed: true,
      owner: { workerId: "worker-b", attempt: 2 },
    });

    const staleHeartbeat = await heartbeatRunOwnership(
      store,
      run.id,
      "worker-a",
      at(run, RUN_OWNER_LEASE_MS + 2_000)
    );
    expect(staleHeartbeat).toMatchObject({ renewed: false, reason: "not_owner" });
  });
});

describe("heartbeatRunOwnership", () => {
  it("dono renova e empurra a expiração; não-dono e sem dono não renovam", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);

    const noOwner = await heartbeatRunOwnership(store, run.id, "worker-a", at(run, 0));
    expect(noOwner).toMatchObject({ renewed: false, reason: "no_owner" });

    await claimRunOwnership(store, run.id, "worker-a", at(run, 0));
    const intruder = await heartbeatRunOwnership(store, run.id, "worker-b", at(run, 30_000));
    expect(intruder).toMatchObject({ renewed: false, reason: "not_owner" });

    const renewed = await heartbeatRunOwnership(store, run.id, "worker-a", at(run, 30_000));
    expect(renewed).toMatchObject({ renewed: true, owner: { attempt: 1 } });
    if (renewed.renewed) {
      expect(renewed.owner.heartbeatAt).toBe(at(run, 30_000).toISOString());
      expect(renewed.owner.leaseExpiresAt).toBe(
        new Date(at(run, 30_000).getTime() + RUN_OWNER_LEASE_MS).toISOString()
      );
    }
    // Lease original expiraria aos 60s; com heartbeat vale até 90s.
    const stored = await store.getRun(run.id);
    expect(isRunStale(stored!, at(run, 61_000))).toBe(false);
    expect(isRunStale(stored!, at(run, 91_000))).toBe(true);
    expect(await store.listEvents(run.id)).toHaveLength(1); // heartbeat não polui o log
  });

  it("heartbeat após expirar não revive o lease (tem de reclamar)", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await claimRunOwnership(store, run.id, "worker-a", at(run, 0));

    const late = await heartbeatRunOwnership(
      store,
      run.id,
      "worker-a",
      at(run, RUN_OWNER_LEASE_MS + 1_000)
    );
    expect(late).toMatchObject({ renewed: false, reason: "lease_expired" });
  });
});

describe("isRunStale / reapStaleRun", () => {
  it("running órfão sem dono há >10min: reaper fecha com worker_lost, idempotente", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);

    expect(isRunStale(run, at(run, RUN_STALE_NO_OWNER_MS))).toBe(false);
    expect(isRunStale(run, at(run, RUN_STALE_NO_OWNER_MS + 1))).toBe(true);

    const early = await reapStaleRun(store, run, at(run, 60_000));
    expect(early).toMatchObject({ reaped: false, reason: "not_stale" });

    const reaped = await reapStaleRun(store, run, at(run, RUN_STALE_NO_OWNER_MS + 1));
    expect(reaped).toMatchObject({ reaped: true, duplicate: false });
    if (reaped.reaped) expect(reaped.run.status).toBe("failed");

    const events = await store.listEvents(run.id);
    const failed = events.filter((e) => e.type === "run_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].payload.reason).toBe("worker_lost");
    expect(failed[0].idempotencyKey).toBe(`reap:${run.id}:${run.lastSeq}`);

    // Segunda chamada com o mesmo snapshot velho: nada novo gravado.
    const again = await reapStaleRun(store, run, at(run, RUN_STALE_NO_OWNER_MS + 2));
    expect(again).toMatchObject({ reaped: false, reason: "not_stale" });
    expect(
      (await store.listEvents(run.id)).filter((e) => e.type === "run_failed")
    ).toHaveLength(1);
  });

  it("reapers concorrentes geram um único run_failed (duplicate no perdedor)", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await claimRunOwnership(store, run.id, "worker-a", at(run, 0));
    const snapshot = (await store.getRun(run.id))!;
    const now = at(run, RUN_OWNER_LEASE_MS + 1_000);

    const results = await Promise.all([
      reapStaleRun(store, snapshot, now),
      reapStaleRun(store, snapshot, now),
    ]);
    expect(results.every((r) => r.reaped)).toBe(true);
    expect(results.filter((r) => r.reaped && !r.duplicate)).toHaveLength(1);
    expect(results.filter((r) => r.reaped && r.duplicate)).toHaveLength(1);
    const failed = (await store.listEvents(run.id)).filter(
      (e) => e.type === "run_failed"
    );
    expect(failed).toHaveLength(1);
    expect(failed[0].payload).toMatchObject({
      reason: "worker_lost",
      ownerWorkerId: "worker-a",
      attempt: 1,
    });
  });

  it("waiting_user e takeover nunca são stale nem reapados, mesmo com lease vencido", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await claimRunOwnership(store, run.id, "worker-a", at(run, 0));
    await openGate(store, {
      runId: run.id,
      epoch: run.epoch,
      kind: "login_password",
      platform: "kiwify.com.br",
      origin: "https://dashboard.kiwify.com.br",
    });
    const waiting = (await store.getRun(run.id))!;
    expect(waiting.status).toBe("waiting_user");
    const muchLater = at(run, 60 * 60_000);
    expect(isRunStale(waiting, muchLater)).toBe(false);
    expect(await reapStaleRun(store, waiting, muchLater)).toMatchObject({
      reaped: false,
      reason: "not_stale",
    });
    expect((await store.getRun(run.id))!.status).toBe("waiting_user");

    const store2 = new FakeRunStore();
    const run2 = await newRun(store2);
    await appendRunEvent(store2, {
      runId: run2.id,
      epoch: run2.epoch,
      type: "takeover_started",
      actor: "user",
    });
    const takeover = (await store2.getRun(run2.id))!;
    expect(takeover.status).toBe("takeover");
    expect(isRunStale(takeover, at(run2, 60 * 60_000))).toBe(false);
    expect(await reapStaleRun(store2, takeover, at(run2, 60 * 60_000))).toMatchObject({
      reaped: false,
      reason: "not_stale",
    });
    expect((await store2.getRun(run2.id))!.status).toBe("takeover");
  });

  it("com dono, quem manda é o lease — updatedAt velho não torna stale", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    // Claim 1h depois da última escrita: lease fresco, updatedAt velho.
    await claimRunOwnership(store, run.id, "worker-a", at(run, 60 * 60_000));
    const stored = (await store.getRun(run.id))!;
    expect(isRunStale(stored, at(run, 60 * 60_000 + 30_000))).toBe(false);
    expect(
      await reapStaleRun(store, stored, at(run, 60 * 60_000 + 30_000))
    ).toMatchObject({ reaped: false, reason: "not_stale" });
  });
});

describe("integração do dono (PR-2): worker do processo, heartbeat, graça", () => {
  it("workerId é único do processo (pid+uuid) e estável entre chamadas", () => {
    const workerId = getProcessWorkerId();
    expect(workerId).toMatch(
      new RegExp(`^worker:${process.pid}:[0-9a-f-]{36}$`)
    );
    expect(getProcessWorkerId()).toBe(workerId);
    expect(RUN_OWNER_HEARTBEAT_MS).toBeLessThan(RUN_OWNER_LEASE_MS);
  });

  it("heartbeat periódico renova o lease; stop limpa e não renova mais", async () => {
    vi.useFakeTimers();
    try {
      const store = new FakeRunStore();
      const run = await newRun(store);
      const claimed = await claimRunOwnership(
        store,
        run.id,
        "worker-a",
        new Date()
      );
      expect(claimed.claimed).toBe(true);
      const before = getRunOwner((await store.getRun(run.id))!)!;
      const stop = startRunOwnershipHeartbeat(store, run.id, "worker-a", {
        intervalMs: 1_000,
      });
      await vi.advanceTimersByTimeAsync(2_500);
      const during = getRunOwner((await store.getRun(run.id))!)!;
      expect(Date.parse(during.heartbeatAt)).toBeGreaterThan(
        Date.parse(before.heartbeatAt)
      );
      expect(Date.parse(during.leaseExpiresAt)).toBeGreaterThan(
        Date.parse(before.leaseExpiresAt)
      );
      stop();
      stop(); // idempotente
      await vi.advanceTimersByTimeAsync(5_000);
      const after = getRunOwner((await store.getRun(run.id))!)!;
      expect(after.heartbeatAt).toBe(during.heartbeatAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it("graça pós-gate: lease vencido na espera não torna stale logo após a resolução", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store);
    await claimRunOwnership(store, run.id, "worker-a", at(run, 0));
    const stored = (await store.getRun(run.id))!;
    // Gate resolvido 1h depois: updatedAt fresco, lease vencido há muito.
    const resolvedAt = at(run, 60 * 60_000);
    const justResolved = { ...stored, updatedAt: resolvedAt };
    expect(isRunStale(justResolved, new Date(resolvedAt.getTime() + 30_000))).toBe(false);
    expect(
      isRunStale(
        justResolved,
        new Date(resolvedAt.getTime() + RUN_OWNER_LEASE_MS + 1)
      )
    ).toBe(true);
  });
});

describe("updateRunBudgetCas (porta)", () => {
  it("budget esperado divergente = conflito, nada escrito", async () => {
    const store = new FakeRunStore();
    const run = await newRun(store, { maxSteps: 5 });
    const result = await store.updateRunBudgetCas({
      runId: run.id,
      expectedEpoch: run.epoch,
      expectedLastSeq: run.lastSeq,
      expectedBudget: { maxSteps: 999 },
      budget: { maxSteps: 1 },
    });
    expect(result).toEqual({ updated: false, reason: "conflict" });
    expect((await store.getRun(run.id))!.budget).toEqual({ maxSteps: 5 });
  });
});
