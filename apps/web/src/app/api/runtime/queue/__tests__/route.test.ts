import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Contrato de /api/runtime/queue: TODA resposta é JSON tipado, inclusive em
 * falha inesperada (nunca HTML 500 do framework). Cobre leitura (GET),
 * processamento manual (POST) e classificação de falhas de banco/schema.
 */

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  healthImpl: async (): Promise<unknown> => ({}),
  healthCalls: 0,
  processImpl: async (): Promise<unknown> => ({ processed: [], releasedApprovals: 0 }),
  recoveryImpl: async (): Promise<unknown> => ({
    checkedAt: "2026-11-29T00:00:00.000Z",
    recovered: [],
    failed: [],
    stalePending: { count: 0, oldestAvailableAt: null },
    items: [],
  }),
}));

vi.mock("@/lib/auth/session", () => {
  class AuthError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "AuthError";
    }
  }
  return {
    AuthError,
    requireUser: async () => {
      if (!state.user) throw new AuthError("UNAUTHORIZED");
      return state.user;
    },
  };
});

vi.mock("@/lib/runtime/runtimeJobHealth", () => ({
  getUserRuntimeJobHealth: async () => {
    state.healthCalls += 1;
    return state.healthImpl();
  },
}));

vi.mock("@/lib/runtime/durableJobs", () => ({
  RUNTIME_JOB_LEASE_MS: 8 * 60 * 1000,
  RUNTIME_JOB_STALE_PENDING_MS: 15 * 60 * 1000,
  recoverStuckRuntimeJobs: async () => state.recoveryImpl(),
}));

vi.mock("@/lib/runtime/processUserJobs", () => ({
  processUserRuntimeJobs: async () => state.processImpl(),
}));

import { GET, POST } from "../route";
import { summarizeProcessed } from "@/lib/runtime/queueSummary";

const USER = { id: "11111111-1111-1111-1111-111111111111" };

const healthyQueue = {
  checkedAt: "2026-11-29T00:00:00.000Z",
  counts: { pending: 2, running: 1, waitingApproval: 1, succeeded: 4, failed: 1, cancelled: 0 },
  expiredRunningLeases: 0,
  stalePending: 0,
  oldestPendingAt: null,
  oldestRunningAt: null,
  oldestWaitingApprovalAt: null,
};

function post(body: unknown = {}) {
  return POST({ json: async () => body, headers: new Headers() } as never);
}

async function bodyOf(res: Response) {
  expect(res.headers.get("content-type")).toContain("application/json");
  return res.json() as Promise<Record<string, unknown>>;
}

describe("GET /api/runtime/queue", () => {
  beforeEach(() => {
    state.user = USER;
    state.healthCalls = 0;
    state.healthImpl = async () => healthyQueue;
  });

  it("responde JSON com a fila do usuário quando o banco está saudável", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.ok).toBe(true);
    expect(body.queue).toMatchObject({ counts: { pending: 2 } });
  });

  it("401 é JSON tipado (nunca HTML)", async () => {
    state.user = null;
    const res = await GET();
    expect(res.status).toBe(401);
    const body = await bodyOf(res);
    expect(body).toMatchObject({ ok: false, code: "UNAUTHORIZED", retryable: false });
    expect(String(body.reference)).toMatch(/^q_/);
  });

  it("falha transitória após uma nova tentativa vira 503 JSON retryable", async () => {
    state.healthImpl = async () => {
      throw new Error("fetch failed: Neon HTTP");
    };
    const res = await GET();
    expect(res.status).toBe(503);
    expect(state.healthCalls).toBe(2);
    const body = await bodyOf(res);
    expect(body).toMatchObject({ ok: false, code: "QUEUE_UNAVAILABLE", retryable: true });
    expect(String(body.message)).not.toContain("fetch failed");
  });

  it("coluna ausente no banco (SQLSTATE 42703) vira QUEUE_SCHEMA_MISMATCH não retryable", async () => {
    state.healthImpl = async () => {
      const error = new Error('column "kind" does not exist') as Error & { code: string };
      error.code = "42703";
      throw error;
    };
    const res = await GET();
    expect(res.status).toBe(503);
    const body = await bodyOf(res);
    expect(body.code).toBe("QUEUE_SCHEMA_MISMATCH");
    expect(body.retryable).toBe(false);
    expect(String(body.message)).toContain("migration");
  });

  it("uma nova tentativa bem-sucedida não propaga erro", async () => {
    let first = true;
    state.healthImpl = async () => {
      if (first) {
        first = false;
        throw new Error("timeout");
      }
      return healthyQueue;
    };
    const res = await GET();
    expect(res.status).toBe(200);
    expect(state.healthCalls).toBe(2);
  });
});

describe("POST /api/runtime/queue", () => {
  beforeEach(() => {
    state.user = USER;
    state.healthImpl = async () => healthyQueue;
    state.processImpl = async () => ({
      processed: [
        { id: "job-1", status: "SUCCEEDED" },
        { id: "job-2", status: "FAILED", error: "MODEL_CALL_FAILED" },
        { id: "job-3", status: "PENDING" },
      ],
      releasedApprovals: 1,
    });
  });

  it("retorna o resultado real do lote (processados, falhas, restantes)", async () => {
    const res = await post({ maxJobs: 3 });
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.ok).toBe(true);
    expect(body.processedCount).toBe(3);
    expect(body.failed).toBe(1);
    // PENDING 2 + RUNNING 1 + WAITING 1 da leitura posterior ao processamento.
    expect(body.remaining).toBe(4);
    expect(body.summary).toMatchObject({
      processed: 3,
      succeeded: 1,
      failed: 1,
      requeued: 1,
      remaining: 4,
    });
    expect(body.recovery).toMatchObject({ recovered: [], failed: [] });
  });

  it("corpo inválido é 400 JSON (não executa o processamento)", async () => {
    state.processImpl = async () => {
      throw new Error("não deveria rodar");
    };
    const res = await post({ maxJobs: 99 });
    expect(res.status).toBe(400);
    const body = await bodyOf(res);
    expect(body).toMatchObject({ ok: false, code: "INVALID_BODY", retryable: false });
  });

  it("exceção no processamento vira 500 JSON com código tipado e referência", async () => {
    state.processImpl = async () => {
      throw new Error("boom inesperado");
    };
    const res = await post({});
    expect(res.status).toBe(500);
    const body = await bodyOf(res);
    expect(body).toMatchObject({ ok: false, code: "PROCESS_FAILED", retryable: true });
    expect(String(body.message)).not.toContain("boom inesperado");
    expect(String(body.reference)).toMatch(/^p_/);
  });

  it("falha na recuperação de jobs presos não impede o processamento", async () => {
    state.recoveryImpl = async () => {
      throw new Error("recovery down");
    };
    const res = await post({});
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.recovery).toMatchObject({ ok: false, code: "RECOVERY_SKIPPED" });
    expect(body.processedCount).toBe(3);
  });
});

describe("summarizeProcessed", () => {
  it("classifica cada status sem inventar sucesso", () => {
    const summary = summarizeProcessed(
      [
        { id: "1", status: "SUCCEEDED" },
        { id: "2", status: "ERROR" },
        { id: "3", status: "CANCELLED" },
        { id: "4", status: "CONTINUED" },
        { id: "5", status: "WAITING_APPROVAL" },
      ],
      null
    );
    expect(summary).toEqual({
      processed: 5,
      succeeded: 1,
      failed: 1,
      cancelled: 1,
      requeued: 2,
      remaining: null,
    });
  });
});
