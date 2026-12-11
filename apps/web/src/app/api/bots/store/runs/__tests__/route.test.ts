import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Contrato de GET /api/bots/store/runs: TODA resposta é JSON tipado.
 * Tabela ausente (migration 0048 não aplicada) NÃO é 500 — vem no payload
 * como `tableExists: false` para o painel mostrar "ainda não ativado".
 */

const LISTING = {
  tableExists: true,
  readError: false,
  runs: [{ id: "run-1", slot: "ranking", ok: true }],
};

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  listingImpl: async (): Promise<unknown> => LISTING,
  pendingImpl: async (): Promise<unknown> => [],
  dispatchConfigured: false,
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

vi.mock("@/lib/bots/storeRunHistory", () => ({
  listStoreRuns: async () => state.listingImpl(),
  listPendingStoreRunRequests: async () => state.pendingImpl(),
  isStoreDispatchConfigured: () => state.dispatchConfigured,
}));

import { GET } from "../route";

const USER = { id: "11111111-1111-1111-1111-111111111111" };

async function bodyOf(res: Response) {
  expect(res.headers.get("content-type")).toContain("application/json");
  return res.json() as Promise<Record<string, unknown>>;
}

describe("GET /api/bots/store/runs", () => {
  beforeEach(() => {
    state.user = USER;
    state.listingImpl = async () => LISTING;
    state.pendingImpl = async () => [];
    state.dispatchConfigured = false;
  });

  it("200 com histórico, pendentes e modo de disparo", async () => {
    state.pendingImpl = async () => [{ id: "req-1", slot: "triage", status: "pending" }];
    const res = await GET(new Request("http://localhost/api/bots/store/runs"));
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.ok).toBe(true);
    expect(body.userId).toBe(USER.id);
    const store = body.store as Record<string, unknown>;
    expect(store.tableExists).toBe(true);
    expect(store.dispatchConfigured).toBe(false);
    expect(store.runs).toEqual(LISTING.runs);
    expect(store.pendingRequests).toHaveLength(1);
  });

  it("tabela ausente é 200 com tableExists=false (painel não ativado)", async () => {
    state.listingImpl = async () => ({ tableExists: false, readError: false, runs: [] });
    const res = await GET(new Request("http://localhost/api/bots/store/runs"));
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    const store = body.store as Record<string, unknown>;
    expect(store.tableExists).toBe(false);
    expect(store.runs).toEqual([]);
    expect(store.pendingRequests).toEqual([]);
  });

  it("401 sem usuário", async () => {
    state.user = null;
    const res = await GET(new Request("http://localhost/api/bots/store/runs"));
    expect(res.status).toBe(401);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("UNAUTHORIZED");
  });

  it("500 tipado quando a leitura falha fora da listagem", async () => {
    state.listingImpl = async () => {
      throw new Error("boom");
    };
    const res = await GET(new Request("http://localhost/api/bots/store/runs"));
    expect(res.status).toBe(500);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("STORE_RUNS_UNAVAILABLE");
    expect(body.retryable).toBe(true);
  });
});
