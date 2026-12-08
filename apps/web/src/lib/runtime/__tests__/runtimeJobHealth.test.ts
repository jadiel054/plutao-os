import { describe, expect, it } from "vitest";
import { getWorkerTriggerState, normalizeRuntimeJobHealth } from "../runtimeJobHealth";

describe("runtime job health", () => {
  it("normaliza contagens agregadas e timestamps sem expor identificadores", () => {
    const checkedAt = new Date("2026-10-08T04:00:00.000Z");
    const health = normalizeRuntimeJobHealth(
      {
        pending: "2",
        running: 1,
        waitingApproval: "3",
        succeeded: "10",
        failed: 4,
        cancelled: "5",
        expiredRunningLeases: "1",
        stalePending: "2",
        oldestPendingAt: "2026-10-08T03:55:00.000Z",
        oldestRunningAt: new Date("2026-10-08T03:50:00.000Z"),
        oldestWaitingApprovalAt: null,
        lastActivityAt: "2026-10-08T03:59:30.000Z",
        lastSucceededAt: new Date("2026-10-08T03:45:00.000Z"),
      },
      checkedAt
    );

    expect(health).toEqual({
      checkedAt: "2026-10-08T04:00:00.000Z",
      counts: {
        pending: 2,
        running: 1,
        waitingApproval: 3,
        succeeded: 10,
        failed: 4,
        cancelled: 5,
      },
      expiredRunningLeases: 1,
      stalePending: 2,
      oldestPendingAt: "2026-10-08T03:55:00.000Z",
      oldestRunningAt: "2026-10-08T03:50:00.000Z",
      oldestWaitingApprovalAt: null,
      lastActivityAt: "2026-10-08T03:59:30.000Z",
      lastSucceededAt: "2026-10-08T03:45:00.000Z",
    });
    expect(JSON.stringify(health)).not.toContain("missionId");
    expect(JSON.stringify(health)).not.toContain("executionId");
  });

  it("fecha valores inválidos e negativos de forma segura", () => {
    const health = normalizeRuntimeJobHealth(
      {
        pending: "not-a-number",
        running: -1,
        waitingApproval: undefined,
        succeeded: null,
        failed: 0,
        cancelled: 0,
        expiredRunningLeases: "NaN",
        stalePending: -3,
        oldestPendingAt: "invalid-date",
        oldestRunningAt: undefined,
        oldestWaitingApprovalAt: null,
        lastActivityAt: "not-a-date",
        lastSucceededAt: undefined,
      },
      new Date("2026-10-08T04:00:00.000Z")
    );

    expect(health.counts).toEqual({
      pending: 0,
      running: 0,
      waitingApproval: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
    });
    expect(health.expiredRunningLeases).toBe(0);
    expect(health.stalePending).toBe(0);
    expect(health.oldestPendingAt).toBeNull();
    expect(health.lastActivityAt).toBeNull();
    expect(health.lastSucceededAt).toBeNull();
  });

  it("preserva null quando o worker nunca tocou nenhum job (sem drenagem)", () => {
    const health = normalizeRuntimeJobHealth(
      {
        pending: 1,
        running: 0,
        waitingApproval: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
        expiredRunningLeases: 0,
        stalePending: 0,
        oldestPendingAt: "2026-10-08T03:55:00.000Z",
        oldestRunningAt: null,
        oldestWaitingApprovalAt: null,
        lastActivityAt: null,
        lastSucceededAt: null,
      },
      new Date("2026-10-08T04:00:00.000Z")
    );

    expect(health.lastActivityAt).toBeNull();
    expect(health.lastSucceededAt).toBeNull();
  });
});

describe("getWorkerTriggerState", () => {
  const originalQueue = process.env.RUNTIME_WORKER_QUEUE_ENABLED;
  const originalVercel = process.env.VERCEL_ENV;

  function restore() {
    if (originalQueue === undefined) delete process.env.RUNTIME_WORKER_QUEUE_ENABLED;
    else process.env.RUNTIME_WORKER_QUEUE_ENABLED = originalQueue;
    if (originalVercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalVercel;
  }

  it("wake ligado só com flag true em production", () => {
    process.env.RUNTIME_WORKER_QUEUE_ENABLED = "true";
    process.env.VERCEL_ENV = "production";
    try {
      expect(getWorkerTriggerState()).toEqual({
        wakeEnabled: true,
        queueEnabled: true,
        vercelEnv: "production",
      });
    } finally {
      restore();
    }
  });

  it("caso do reteste pós-#234: flag ausente desliga o wake", () => {
    delete process.env.RUNTIME_WORKER_QUEUE_ENABLED;
    process.env.VERCEL_ENV = "production";
    try {
      expect(getWorkerTriggerState()).toEqual({
        wakeEnabled: false,
        queueEnabled: false,
        vercelEnv: "production",
      });
    } finally {
      restore();
    }
  });

  it("flag true fora de production também desliga o wake", () => {
    process.env.RUNTIME_WORKER_QUEUE_ENABLED = "true";
    process.env.VERCEL_ENV = "preview";
    try {
      expect(getWorkerTriggerState().wakeEnabled).toBe(false);
    } finally {
      restore();
    }
  });
});
