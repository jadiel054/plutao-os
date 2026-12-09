import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Contrato de /api/computer/sessions: TODA resposta é JSON tipado, inclusive
 * em falha inesperada (nunca HTML 500 do framework). Tabela ausente NÃO é
 * 500 — vem no payload como `tableExists: false` (o módulo de saúde já
 * classifica; aqui só se testa o contrato da rota).
 */

const HEALTH = {
  checkedAt: "2026-12-09T06:00:00.000Z",
  browser: { kind: "browser", tableExists: true, readError: false, sessions: [] },
  terminal: { kind: "terminal", tableExists: false, readError: false, sessions: [] },
};

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  healthImpl: async (): Promise<unknown> => HEALTH,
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

vi.mock("@/lib/computer/computerSessionHealth", () => ({
  getComputerSessionHealth: async () => state.healthImpl(),
}));

import { GET } from "../route";

const USER = { id: "11111111-1111-1111-1111-111111111111" };

async function bodyOf(res: Response) {
  expect(res.headers.get("content-type")).toContain("application/json");
  return res.json() as Promise<Record<string, unknown>>;
}

describe("GET /api/computer/sessions", () => {
  beforeEach(() => {
    state.user = USER;
    state.healthImpl = async () => HEALTH;
  });

  it("200 com as sessões do usuário autenticado", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.ok).toBe(true);
    expect(body.scope).toBe("user");
    expect(body.userId).toBe(USER.id);
    expect(typeof body.reference).toBe("string");
    expect((body.reference as string).startsWith("r_")).toBe(true);
    expect(body.sessions).toEqual(HEALTH);
  });

  it("401 sem usuário (painel some, sem erro visível)", async () => {
    state.user = null;
    const res = await GET();
    expect(res.status).toBe(401);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("UNAUTHORIZED");
    expect(body.retryable).toBe(false);
  });

  it("500 tipado quando a leitura falha fora do health", async () => {
    state.healthImpl = async () => {
      throw new Error("boom");
    };
    const res = await GET();
    expect(res.status).toBe(500);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("COMPUTER_SESSIONS_UNAVAILABLE");
    expect(body.retryable).toBe(true);
    expect(typeof body.reference).toBe("string");
  });
});
