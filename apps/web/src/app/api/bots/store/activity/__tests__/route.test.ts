import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Contrato de GET /api/bots/store/activity (F2): feed das últimas
 * rodadas + rodada ativa + próximo slot. Tabela ausente (migration 0049
 * não aplicada) NÃO é 500 — vem como `tableExists: false` e o
 * `nextSlot` continua válido. Toda resposta é JSON tipado.
 */

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  listingImpl: async (_limitRuns: number): Promise<unknown> => ({
    tableExists: true,
    events: [],
  }),
  lastLimitRuns: null as number | null,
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

vi.mock("@/lib/bots/storeActivity", async () => {
  const actual = await vi.importActual<typeof import("@/lib/bots/storeActivity")>(
    "@/lib/bots/storeActivity"
  );
  return {
    ...actual,
    listStoreActivityEvents: async (limitRuns: number) => {
      state.lastLimitRuns = limitRuns;
      return state.listingImpl(limitRuns);
    },
  };
});

import { GET } from "../route";

const USER = { id: "11111111-1111-1111-1111-111111111111" };

async function bodyOf(res: Response) {
  expect(res.headers.get("content-type")).toContain("application/json");
  return res.json() as Promise<Record<string, unknown>>;
}

function startedEvent(minutesAgo: number) {
  return {
    id: "evt-1",
    runKey: "run-ativa",
    slot: "ranking",
    kind: "round_started",
    title: "Rodada Ranking + roteiros começou",
    detail: {},
    createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    screenshotDataUrl: null,
  };
}

describe("GET /api/bots/store/activity", () => {
  beforeEach(() => {
    state.user = USER;
    state.lastLimitRuns = null;
    state.listingImpl = async () => ({ tableExists: true, events: [] });
  });

  it("200 com eventos, rodada ativa e próximo slot", async () => {
    const events = [startedEvent(1)];
    state.listingImpl = async () => ({ tableExists: true, events });
    const res = await GET(new Request("http://localhost/api/bots/store/activity"));
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.ok).toBe(true);
    expect(body.tableExists).toBe(true);
    expect(body.activeRunKey).toBe("run-ativa");
    expect(body.events).toEqual(events);
    const nextSlot = body.nextSlot as Record<string, unknown>;
    expect(["triage", "ranking", "closing"]).toContain(nextSlot.slotId);
    expect(typeof nextSlot.label).toBe("string");
    expect(new Date(nextSlot.atIso as string).getTime()).toBeGreaterThan(Date.now() - 1000);
    expect(state.lastLimitRuns).toBe(5);
  });

  it("sem rodada ativa: activeRunKey null; limitRuns da query é repassado", async () => {
    state.listingImpl = async () => ({
      tableExists: true,
      events: [{ ...startedEvent(30) }],
    });
    const res = await GET(
      new Request("http://localhost/api/bots/store/activity?limitRuns=3")
    );
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.activeRunKey).toBeNull();
    expect(state.lastLimitRuns).toBe(3);
  });

  it("tabela ausente é 200 com tableExists=false e nextSlot válido", async () => {
    state.listingImpl = async () => ({ tableExists: false, events: [] });
    const res = await GET(new Request("http://localhost/api/bots/store/activity"));
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.tableExists).toBe(false);
    expect(body.events).toEqual([]);
    expect(body.activeRunKey).toBeNull();
    const nextSlot = body.nextSlot as Record<string, unknown>;
    expect(["triage", "ranking", "closing"]).toContain(nextSlot.slotId);
  });

  it("401 sem usuário", async () => {
    state.user = null;
    const res = await GET(new Request("http://localhost/api/bots/store/activity"));
    expect(res.status).toBe(401);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("UNAUTHORIZED");
  });

  it("500 tipado quando a leitura falha", async () => {
    state.listingImpl = async () => {
      throw new Error("boom");
    };
    const res = await GET(new Request("http://localhost/api/bots/store/activity"));
    expect(res.status).toBe(500);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("STORE_ACTIVITY_UNAVAILABLE");
    expect(body.retryable).toBe(true);
  });
});
