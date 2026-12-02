/**
 * /api/bots/[id]/workspace — arquivos persistentes do bot (0037).
 *
 * Garantias testadas:
 *  - isolamento: bot de outro usuário responde 404 (não revela existência);
 *  - bot arquivado não recebe novos arquivos (409), mas continua legível;
 *  - gravação persiste no store do próprio bot/usuário.
 *
 * `loadOwnedBot` é simulado com a mesma semântica real (id + userId + kind bot).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  user: { id: "user-1" } as { id: string } | null,
  bots: {} as Record<string, Row>,
  files: [] as Row[],
  seq: 0,
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => state.user,
}));

vi.mock("@/lib/bots/context", () => ({
  loadOwnedBot: async (id: string, userId: string, opts?: { includeArchived?: boolean }) => {
    const bot = state.bots[id];
    if (!bot || bot.userId !== userId) return null;
    if (!opts?.includeArchived && (bot.isArchived || bot.status === "archived")) return null;
    return bot;
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: unknown) => (row: Row) => row[col] === val,
  and:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.every((pred) => pred(row)),
  asc: (col: string) => ({ asc: col }),
  desc: (col: string) => ({ desc: col }),
}));

vi.mock("@plutao/db", () => ({
  botWorkspaceFiles: {
    __table: "botWorkspaceFiles",
    botId: "botId",
    userId: "userId",
    path: "path",
    content: "content",
    mime: "mime",
    size: "size",
    source: "source",
    missionId: "missionId",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  },
}));

vi.mock("@/lib/db", () => {
  const chain = (rows: Row[]) => ({
    limit: (n: number) => Promise.resolve(rows.slice(0, n)),
    orderBy: (_spec: unknown) => chain(rows),
    then: (resolve: (v: Row[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject),
  });
  const countOf = (rows: Row[]) => Promise.resolve([{ total: rows.length }]);
  return {
    getDb: () => ({
      select: (selection?: Row) => ({
        from: (_table: unknown) => ({
          where: (pred: (row: Row) => boolean) => {
            const rows = state.files.filter(pred);
            if (selection && "total" in selection) return countOf(rows);
            return chain(rows);
          },
        }),
      }),
      insert: () => ({
        values: (values: Row) => ({
          onConflictDoUpdate: (spec: { target: unknown; set: Row }) => ({
            returning: async () => {
              const existing = state.files.find(
                (row) => row.botId === values.botId && row.path === values.path && row.userId === values.userId
              );
              if (existing) {
                Object.assign(existing, spec.set);
                return [existing];
              }
              state.seq += 1;
              const row = { id: `file-${state.seq}`, ...values, ...spec.set };
              state.files.push(row);
              return [row];
            },
          }),
          returning: async () => {
            state.seq += 1;
            const row = { id: `file-${state.seq}`, ...values };
            state.files.push(row);
            return [row];
          },
        }),
      }),
      delete: () => ({
        where: (pred: (row: Row) => boolean) => ({
          returning: async () => {
            const removed = state.files.filter(pred);
            state.files = state.files.filter((row) => !pred(row));
            return removed.map((row) => ({ id: row.id }));
          },
        }),
      }),
    }),
  };
});

import { DELETE, GET, POST } from "../route";

function makeRequest(method: string, url: string, body?: Row): Request {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }) as unknown as Request;
}

async function call(method: string, url: string, body?: Row) {
  const req = makeRequest(method, url, body);
  const params = Promise.resolve({ id: new URL(url).pathname.split("/")[3] ?? "bot-1" });
  if (method === "GET") return GET(req as never, { params });
  if (method === "POST") return POST(req as never, { params });
  return DELETE(req as never, { params });
}

function seedBot(over: Row = {}): Row {
  const bot = {
    id: "bot-1",
    userId: "user-1",
    kind: "bot",
    name: "Vendas",
    status: "active",
    isArchived: false,
    ...over,
  };
  state.bots[bot.id as string] = bot;
  return bot;
}

beforeEach(() => {
  state.user = { id: "user-1" };
  state.bots = {};
  state.files = [];
  seedBot();
});

describe("GET /api/bots/[id]/workspace", () => {
  it("exige sessão", async () => {
    state.user = null;
    const res = await call("GET", "http://localhost/api/bots/bot-1/workspace");
    expect(res.status).toBe(401);
  });

  it("responde 404 para bot de outro usuário", async () => {
    seedBot({ id: "bot-alheio", userId: "user-2" });
    const res = await call("GET", "http://localhost/api/bots/bot-alheio/workspace");
    expect(res.status).toBe(404);
  });

  it("lista arquivos do próprio bot com preview truncado", async () => {
    state.files.push({
      id: "file-1",
      botId: "bot-1",
      userId: "user-1",
      path: "notas.md",
      content: "x".repeat(3000),
      mime: "text/markdown",
      size: 3000,
      source: "user",
    });
    const res = await call("GET", "http://localhost/api/bots/bot-1/workspace");
    const data = (await res.json()) as { files: Array<{ path: string; truncated: boolean }> };
    expect(res.status).toBe(200);
    expect(data.files).toHaveLength(1);
    expect(data.files[0].truncated).toBe(true);
  });
});

describe("POST /api/bots/[id]/workspace", () => {
  it("responde 404 para bot de outro usuário", async () => {
    seedBot({ id: "bot-alheio", userId: "user-2" });
    const res = await call("POST", "http://localhost/api/bots/bot-alheio/workspace", {
      path: "a.md",
      content: "oi",
    });
    expect(res.status).toBe(404);
  });

  it("bloqueia escrita em bot arquivado (409)", async () => {
    seedBot({ id: "bot-off", status: "archived", isArchived: true });
    const res = await call("POST", "http://localhost/api/bots/bot-off/workspace", {
      path: "a.md",
      content: "oi",
    });
    expect(res.status).toBe(409);
    expect(state.files).toHaveLength(0);
  });

  it("recusa caminho com traversal (400) e grava caminho válido", async () => {
    const bad = await call("POST", "http://localhost/api/bots/bot-1/workspace", {
      path: "../escape",
      content: "oi",
    });
    expect(bad.status).toBe(400);
    expect(state.files).toHaveLength(0);

    const ok = await call("POST", "http://localhost/api/bots/bot-1/workspace", {
      path: "campanhas/plano.md",
      content: "conteúdo real",
    });
    expect(ok.status).toBe(201);
    expect(state.files).toHaveLength(1);
    expect(state.files[0].path).toBe("campanhas/plano.md");
    expect(state.files[0].userId).toBe("user-1");
    expect(state.files[0].source).toBe("user");
  });
});

describe("DELETE /api/bots/[id]/workspace", () => {
  it("recusa remover arquivo inexistente (404)", async () => {
    const res = await call("DELETE", "http://localhost/api/bots/bot-1/workspace?path=inexistente.md");
    expect(res.status).toBe(404);
  });

  it("remove arquivo do próprio bot", async () => {
    state.files.push({
      id: "file-1",
      botId: "bot-1",
      userId: "user-1",
      path: "notas.md",
      content: "x",
    });
    const res = await call("DELETE", "http://localhost/api/bots/bot-1/workspace?path=notas.md");
    expect(res.status).toBe(200);
    expect(state.files).toHaveLength(0);
  });
});
