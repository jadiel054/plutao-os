/**
 * GET /api/confirmations/pending — run gate só de run ATIVO (terminal
 * completed/failed/stopped/superseded fora), mais recente primeiro,
 * DTO write+run com createdAt. Mock no padrão existente: schema real
 * de @plutao/db, só createDb/auth/listPendingGates substituídos; a
 * condição da query é conferida no SQL gerado pelo drizzle.
 */
import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const h = vi.hoisted(() => ({
  where: undefined as SQL | undefined,
  orderBy: undefined as SQL | undefined,
  runStatus: "waiting_user",
  failStore: false,
  closed: [] as string[],
}));

vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: async () => ({ id: "user-1" }),
}));

vi.mock("@/lib/connectors/gates", () => ({
  listPendingGates: async () => [
    {
      id: "write-1",
      provider: "github",
      capability: "create_pr",
      target: "repo",
      summary: "abrir PR",
      contentPreview: null,
      payload: {},
      missionId: null,
      createdAt: new Date("2026-12-21T01:00:00.000Z"),
      expiresAt: new Date("2026-12-21T05:00:00.000Z"),
    },
  ],
}));

vi.mock("@plutao/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@plutao/db")>();
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: (condition: SQL) => {
      h.where = condition;
      return chain;
    },
    orderBy: (order: SQL) => {
      h.orderBy = order;
      return chain;
    },
    limit: async () => [
      {
        runId: "run-1",
        runStatus: h.runStatus,
        id: "run-gate-1",
        kind: "login_password",
        platform: "kiwify.com.br",
        createdAt: new Date("2026-12-21T02:00:00.000Z"),
        expiresAt: null,
        conversationId: "conv-1",
        botId: "bot-1",
        objective: "ver produtos",
      },
    ],
  };
  return {
    ...actual,
    createDb: () => ({ select: () => chain }),
  };
});

vi.mock("@/lib/runs/runStore", () => ({
  getRunStore: () => ({
    getRun: async (id: string) => {
      if (h.failStore) throw new Error("store down");
      return { id, status: h.runStatus, epoch: 1 };
    },
  }),
  closeGate: async (_store: unknown, input: { expectedGateId: string }) => {
    h.closed.push(input.expectedGateId);
    return { closed: true };
  },
}));

vi.mock("@/lib/runs/gateView", () => ({
  expireGateForRun: async () => ({ gate: { id: "run-gate-1" } }),
}));

import { GET } from "../route";

describe("GET /api/confirmations/pending", () => {
  it("exclui run terminal, ordena desc e entrega createdAt nos dois DTOs", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.writeGates[0].createdAt).toBe("2026-12-21T01:00:00.000Z");
    expect(body.runGates[0].createdAt).toBe("2026-12-21T02:00:00.000Z");

    expect(body.runGates[0].runId).toBe("run-1");
    const dialect = new PgDialect();
    const where = dialect.sqlToQuery(h.where as SQL);
    expect(where.sql).toContain('"gates"."status" =');
    expect(where.params).toContain("pending");
    const order = dialect.sqlToQuery(h.orderBy as SQL);
    expect(order.sql).toContain('"gates"."created_at" desc');
  });

  it("run terminal: gate órfão fechado por identidade e fora do toast", async () => {
    h.runStatus = "superseded";
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.runGates).toEqual([]);
    expect(h.closed).toContain("run-gate-1");
    h.runStatus = "waiting_user";
  });

  it("falha de leitura vira 503 unknown, nunca lista vazia", async () => {
    h.failStore = true;
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "CONFIRMATIONS_UNAVAILABLE", unknown: true });
    h.failStore = false;
  });
});
