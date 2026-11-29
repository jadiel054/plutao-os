import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Contrato do POST /api/missions/[id]/recover ("Retomar missão").
 * A regra de negócio vive em missionRecovery.ts (testada pelos helpers puros);
 * aqui validamos o mapeamento HTTP: 202 só quando reenfileirou, 409 quando não
 * há ação, 503 quando é retryable — sempre JSON tipado.
 */

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  outcome: null as Record<string, unknown> | null,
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

vi.mock("@/lib/runtime/missionRecovery", () => ({
  recoverMissionRuntime: async () => state.outcome,
}));

import { POST } from "../route";

const MISSION = "22222222-2222-2222-2222-222222222222";
const consistency = {
  state: "EXECUTING_WITHOUT_ACTIVE_JOB",
  consistent: false,
  canRecover: true,
  code: "MISSION_EXECUTING_WITHOUT_ACTIVE_JOB",
  message: "A missão está em andamento, mas não há job ativo na fila.",
  jobId: null,
  jobStatus: null,
  executionId: "exec-1",
  executionStatus: "RUNNING",
};

function call(id = MISSION) {
  return POST({ headers: new Headers() } as never, { params: Promise.resolve({ id }) } as never);
}

async function bodyOf(res: Response) {
  expect(res.headers.get("content-type")).toContain("application/json");
  return res.json() as Promise<Record<string, unknown>>;
}

describe("POST /api/missions/:id/recover", () => {
  beforeEach(() => {
    state.user = { id: "user-1" };
    state.outcome = {
      ok: true,
      outcome: "REQUEUED",
      code: "MISSION_REQUEUED",
      action: "enqueue",
      missionId: MISSION,
      jobId: "job-9",
      executionId: "exec-2",
      consistency,
    };
  });

  it("401 JSON sem sessão", async () => {
    state.user = null;
    const res = await call();
    expect(res.status).toBe(401);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "UNAUTHORIZED" });
  });

  it("202 quando a missão é reenfileirada", async () => {
    const res = await call();
    expect(res.status).toBe(202);
    const body = await bodyOf(res);
    expect(body).toMatchObject({
      ok: true,
      outcome: "REQUEUED",
      code: "MISSION_REQUEUED",
      jobId: "job-9",
      executionId: "exec-2",
      action: "enqueue",
    });
    expect(String(body.reference)).toMatch(/^r_/);
  });

  it("404 JSON quando a missão não é do usuário", async () => {
    state.outcome = {
      ok: false,
      outcome: "NOT_FOUND",
      code: "MISSION_NOT_FOUND",
      message: "Missão não encontrada ou sem acesso.",
      consistency: null,
    };
    const res = await call();
    expect(res.status).toBe(404);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "MISSION_NOT_FOUND" });
  });

  it("409 quando já existe job ativo (nada a reenfileirar)", async () => {
    state.outcome = {
      ok: false,
      outcome: "NO_ACTION",
      code: "MISSION_ALREADY_ACTIVE",
      message: "Job ativo na fila.",
      consistency: { ...consistency, state: "ACTIVE_JOB", consistent: true, code: "MISSION_ACTIVE_JOB" },
    };
    const res = await call();
    expect(res.status).toBe(409);
    const body = await bodyOf(res);
    expect(body).toMatchObject({ ok: false, code: "MISSION_ALREADY_ACTIVE", retryable: true });
    expect(body.consistency).toMatchObject({ state: "ACTIVE_JOB" });
  });

  it("409 quando a missão já é terminal", async () => {
    state.outcome = {
      ok: false,
      outcome: "NO_ACTION",
      code: "MISSION_ALREADY_TERMINAL",
      message: "Missão finalizada.",
      consistency: { ...consistency, state: "TERMINAL", consistent: true },
    };
    const res = await call();
    expect(res.status).toBe(409);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "MISSION_ALREADY_TERMINAL" });
  });

  it("503 FAILED_RETRYABLE preserva o estado e informa motivo + referência", async () => {
    state.outcome = {
      ok: false,
      outcome: "FAILED_RETRYABLE",
      code: "MISSION_RECOVERY_FAILED",
      message: "Não foi possível reenfileirar a missão agora.",
      detail: "DURABLE_QUEUE_UNAVAILABLE",
      consistency,
    };
    const res = await call();
    expect(res.status).toBe(503);
    const body = await bodyOf(res);
    expect(body).toMatchObject({
      ok: false,
      code: "MISSION_RECOVERY_FAILED",
      outcome: "FAILED_RETRYABLE",
      retryable: true,
      detail: "DURABLE_QUEUE_UNAVAILABLE",
    });
    expect(body.ok).toBe(false);
    // Nunca declara conclusão da missão.
    expect(JSON.stringify(body)).not.toContain("COMPLETED");
  });

  it("409 quando o estado exige intervenção manual", async () => {
    state.outcome = {
      ok: false,
      outcome: "NOT_RECOVERABLE",
      code: "MISSION_NOT_RECOVERABLE",
      message: "Execution concluída com missão aberta.",
      consistency: { ...consistency, state: "EXECUTION_COMPLETED_MISSION_OPEN", canRecover: false },
    };
    const res = await call();
    expect(res.status).toBe(409);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "MISSION_NOT_RECOVERABLE", retryable: false });
  });
});
