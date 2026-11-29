/**
 * /api/bots — listagem e criação de bots personalizados.
 *
 * Garantias testadas:
 *  - isolamento: só aparecem bots do usuário autenticado e com kind="bot"
 *    (o perfil principal do Nix nunca vira bot);
 *  - criação grava o dono da sessão, não o que o cliente mandar;
 *  - payload inválido não chega ao banco e o limite por usuário é respeitado.
 *
 * Banco é simulado com um store em memória e predicados de verdade: as rotas
 * usam `eq`/`and` reais para filtrar, então o isolamento é exercitado de fato.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  user: { id: "user-1" } as { id: string } | null,
  seq: 0,
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => state.user,
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: unknown) => (row: Row) => row[col] === val,
  and:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.every((pred) => pred(row)),
  desc: (col: string) => ({ desc: col }),
  count: () => ({ count: true }),
}));

vi.mock("@plutao/db", () => ({
  agents: {
    __table: "agents",
    id: "id",
    userId: "userId",
    kind: "kind",
    name: "name",
    description: "description",
    avatar: "avatar",
    tools: "tools",
    knowledge: "knowledge",
    instructions: "instructions",
    model: "model",
    memoryEnabled: "memoryEnabled",
    welcomeMessage: "welcomeMessage",
    isFavorite: "isFavorite",
    isArchived: "isArchived",
    status: "status",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  },
}));

vi.mock("@/lib/db", () => {
  const query = (rows: Row[]) => ({
    limit: async (n: number) => rows.slice(0, n),
    orderBy: async () => rows,
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject),
  });
  return {
    getDb: () => ({
      select: (selection?: Record<string, unknown>) => ({
        from: () => ({
          where: (pred: (row: Row) => boolean) => {
            const filtered = state.rows.filter(pred);
            if (selection && "total" in selection) return query([{ total: filtered.length }]);
            return query(filtered);
          },
        }),
      }),
      insert: () => ({
        values: (values: Row) => ({
          returning: async () => {
            state.seq += 1;
            const row = { id: `bot-${state.seq}`, ...values };
            state.rows.push(row);
            return [row];
          },
        }),
      }),
    }),
  };
});

import { GET, POST } from "../route";
import { BOT_LIMITS, DEFAULT_BOT_TOOLS } from "@/lib/bots/constants";

function botRow(over: Row = {}): Row {
  return {
    id: "bot-1",
    userId: "user-1",
    kind: "bot",
    name: "Atlas",
    description: "Mentor de produto",
    avatar: "🧭",
    instructions: "Seja direto.",
    tools: ["note"],
    knowledge: [],
    model: null,
    memoryEnabled: true,
    welcomeMessage: null,
    isFavorite: false,
    isArchived: false,
    status: "active",
    createdAt: new Date("2026-11-01T00:00:00Z"),
    updatedAt: new Date("2026-11-01T00:00:00Z"),
    ...over,
  };
}

function getReq(query = "") {
  return new Request(`http://localhost/api/bots${query}`, { method: "GET" }) as never;
}

function postReq(body: unknown) {
  return new Request("http://localhost/api/bots", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }) as never;
}

beforeEach(() => {
  state.rows = [];
  state.user = { id: "user-1" };
  state.seq = 0;
});

describe("GET /api/bots", () => {
  it("responde 401 sem sessão", async () => {
    state.user = null;
    const res = await GET(getReq());
    expect(res.status).toBe(401);
  });

  it("lista só bots do dono — nunca bots de outro usuário nem o agente principal", async () => {
    state.rows = [
      botRow({ id: "bot-1", name: "Atlas" }),
      botRow({ id: "bot-alheio", userId: "user-2", name: "Intruso" }),
      botRow({ id: "agente-nix", kind: "primary", name: "Nix" }),
    ];

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.bots.map((b: Row) => b.id)).toEqual(["bot-1"]);
    expect(json.bots[0].tools).toEqual(["note"]);
  });

  it("filtra arquivados (none/all/only) e busca por nome ou descrição", async () => {
    state.rows = [
      botRow({ id: "bot-1", name: "Atlas" }),
      botRow({ id: "bot-2", name: "Órion", isArchived: true, status: "archived" }),
      botRow({ id: "bot-3", name: "Outro", description: "especialista em atlas" }),
    ];

    const none = await (await GET(getReq("?archived=none"))).json();
    expect(none.bots.map((b: Row) => b.id)).toEqual(["bot-1", "bot-3"]);

    const only = await (await GET(getReq("?archived=only"))).json();
    expect(only.bots.map((b: Row) => b.id)).toEqual(["bot-2"]);

    const search = await (await GET(getReq("?q=ATLAS"))).json();
    expect(search.bots.map((b: Row) => b.id)).toEqual(["bot-1", "bot-3"]);
  });
});

describe("POST /api/bots", () => {
  it("responde 401 sem sessão", async () => {
    state.user = null;
    const res = await POST(postReq({ name: "Atlas" }));
    expect(res.status).toBe(401);
    expect(state.rows).toHaveLength(0);
  });

  it("cria bot com o dono da sessão, kind='bot' e defaults seguros", async () => {
    const res = await POST(postReq({ name: "Atlas", instructions: "Seja direto." }));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.bot).toMatchObject({
      userId: "user-1",
      kind: "bot",
      name: "Atlas",
      tools: [...DEFAULT_BOT_TOOLS],
      memoryEnabled: true,
      status: "active",
      isArchived: false,
    });
    expect(state.rows).toHaveLength(1);
  });

  it("ignora userId/kind injetados no corpo (não permite criar bot em nome de outro)", async () => {
    const res = await POST(
      postReq({ name: "Atlas", userId: "user-2", kind: "primary", isFavorite: true })
    );
    expect(res.status).toBe(201);
    expect(state.rows[0]).toMatchObject({ userId: "user-1", kind: "bot", isFavorite: false });
  });

  it("rejeita payload inválido sem gravar nada", async () => {
    const shortName = await POST(postReq({ name: "A" }));
    expect(shortName.status).toBe(400);

    const unknownTool = await POST(postReq({ name: "Atlas", tools: ["terminal"] }));
    expect(unknownTool.status).toBe(400);
    expect((await unknownTool.json()).field).toBe("tools");

    const badJson = await POST(postReq("{nao-json"));
    expect(badJson.status).toBe(400);

    expect(state.rows).toHaveLength(0);
  });

  it("bloqueia a criação acima do limite por usuário", async () => {
    state.rows = Array.from({ length: BOT_LIMITS.botsPerUser }, (_, i) =>
      botRow({ id: `bot-${i}` })
    );
    const res = await POST(postReq({ name: "Atlas" }));
    expect(res.status).toBe(403);
    expect(state.rows).toHaveLength(BOT_LIMITS.botsPerUser);
  });
});
