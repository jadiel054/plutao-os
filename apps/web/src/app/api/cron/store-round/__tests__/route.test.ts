import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Contrato de GET/POST /api/cron/store-round (frente do agendamento,
 * 2026-12-11): gatilho externo (Vercel Cron / cron-job.org) autenticado
 * por CRON_SECRET. Deduplica se o slot já rodou OK; com token dispara o
 * workflow; sem token enfileira e diz o modo real — nunca finge disparo.
 */

const state = vi.hoisted(() => ({
  alreadyRanAt: null as Date | null,
  dispatchConfigured: false,
  dispatchImpl: async (): Promise<{ dispatched: boolean; error?: string }> => ({
    dispatched: true,
  }),
  createdRequests: [] as Array<{ slot: string; status: string }>,
}));

vi.mock("@/lib/bots/storeRunHistory", () => ({
  recentOkStoreRun: async () => state.alreadyRanAt,
  isStoreDispatchConfigured: () => state.dispatchConfigured,
  dispatchStoreRun: async () => state.dispatchImpl(),
  createStoreRunRequest: async (slot: string, status: string) => {
    state.createdRequests.push({ slot, status });
    return { id: "req-1", slot, status, createdAt: "2026-12-11T17:00:00.000Z", consumedAt: null };
  },
}));

import { GET, POST } from "../route";

function req(url: string, secret?: string) {
  return new Request(url, {
    method: "GET",
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  }) as never;
}

beforeEach(() => {
  state.alreadyRanAt = null;
  state.dispatchConfigured = false;
  state.dispatchImpl = async () => ({ dispatched: true });
  state.createdRequests = [];
  vi.stubEnv("CRON_SECRET", "segredo-de-teste");
});

describe("GET /api/cron/store-round", () => {
  it("sem CRON_SECRET correto responde 401 e não faz nada", async () => {
    const res = await GET(req("http://localhost/api/cron/store-round?slot=ranking", "errado"));
    expect(res.status).toBe(401);
    expect(state.createdRequests).toEqual([]);
  });

  it("slot inválido responde 400", async () => {
    const res = await GET(
      req("http://localhost/api/cron/store-round?slot=almoco", "segredo-de-teste")
    );
    expect(res.status).toBe(400);
  });

  it("slot já rodado OK recentemente: skipped, sem disparar nem enfileirar", async () => {
    state.alreadyRanAt = new Date("2026-12-11T17:10:00.000Z");
    state.dispatchConfigured = true;
    const res = await GET(
      req("http://localhost/api/cron/store-round?slot=ranking", "segredo-de-teste")
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.skipped).toBe(true);
    expect(body.reason).toBe("ALREADY_RAN_RECENTLY");
    expect(state.createdRequests).toEqual([]);
  });

  it("com token configurado dispara o workflow (modo dispatched)", async () => {
    state.dispatchConfigured = true;
    const res = await POST(
      req("http://localhost/api/cron/store-round?slot=triage", "segredo-de-teste")
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.mode).toBe("dispatched");
    expect(state.createdRequests).toEqual([{ slot: "triage", status: "dispatched" }]);
  });

  it("sem token enfileira o pedido e reporta modo queued", async () => {
    const res = await GET(
      req("http://localhost/api/cron/store-round?slot=closing", "segredo-de-teste")
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.mode).toBe("queued");
    expect(state.createdRequests).toEqual([{ slot: "closing", status: "pending" }]);
  });

  it("disparo recusado pelo GitHub cai para a fila com o erro no payload", async () => {
    state.dispatchConfigured = true;
    state.dispatchImpl = async () => ({ dispatched: false, error: "GITHUB_DISPATCH_HTTP_403" });
    const res = await GET(
      req("http://localhost/api/cron/store-round?slot=ranking", "segredo-de-teste")
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.mode).toBe("queued");
    expect(body.dispatchError).toBe("GITHUB_DISPATCH_HTTP_403");
    expect(state.createdRequests).toEqual([{ slot: "ranking", status: "pending" }]);
  });
});
