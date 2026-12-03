/**
 * 0041 — /api/bots/[id]/computer — computador independente por bot.
 *
 * Garantias testadas:
 *  - isolamento: bot de outro usuário responde 404 (não revela existência);
 *  - bot arquivado NÃO liga computador (409) e nada é reservado;
 *  - POST reserva com botId (gate por usuário+bot no PostgreSQL) e cria a
 *    conversa de trabalho real quando ainda não existe;
 *  - SESSION_LIMIT → 409 com a mensagem de contexto do bot; QUOTA → 402;
 *  - PERSISTENCE_UNAVAILABLE → 503 (fail-closed, nenhum navegador sem
 *    control plane durável);
 *  - DELETE encerra APENAS a sessão do bot; sem sessão → 404.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => {
  /** Classe ÚNICA compartilhada pelos mocks de store e sessionManager —
   *  `instanceof` na rota precisa bater com a instância lançada. */
  class PersistenceUnavailableError extends Error {
    constructor(cause?: unknown) {
      super("control plane indisponível");
      this.name = "PersistenceUnavailableError";
      void cause;
    }
  }
  return {
    PersistenceUnavailableError,
    user: { id: "user-1" } as { id: string } | null,
    bots: {} as Record<string, Row>,
    conversations: [] as Row[],
    seq: 0,
    reserveCalls: [] as Array<Row>,
    closeCalls: [] as Array<Row>,
    viewByBot: null as Row | null,
    failReserve: null as string | null,
    persistenceFail: false,
  };
});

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

vi.mock("@/lib/computer/store", () => ({
  PersistenceUnavailableError: state.PersistenceUnavailableError,
}));

vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    // Semântica real do sessionManager.reserve: PersistenceUnavailableError do
    // store é capturado e mapeado para { ok:false, reason:"PERSISTENCE_UNAVAILABLE" }.
    reserve: async (input: Row) => {
      state.reserveCalls.push(input);
      if (state.persistenceFail) return { ok: false, reason: "PERSISTENCE_UNAVAILABLE" };
      if (state.failReserve) return { ok: false, reason: state.failReserve };
      return { ok: true, session: { id: "cmp-new" } };
    },
    durableViewForBot: async (userId: string, botId: string) => {
      void userId;
      void botId;
      if (state.persistenceFail) throw new state.PersistenceUnavailableError();
      if (state.viewByBot) return state.viewByBot;
      return {
        sessionId: null,
        conversationId: null,
        botId: null,
        provider: null,
        status: "offline",
        controller: "agent",
        createdAt: null,
        leaseExpiresAt: null,
        lastSeenAt: null,
        unitsUsed: 0,
        unitsBudget: 1000,
        error: null,
        activeElsewhere: false,
        channelOwner: null,
        persist: { mode: "memory", degraded: false },
        limits: {},
      };
    },
    closeForBot: async (userId: string, botId: string) => {
      state.closeCalls.push({ userId, botId });
      return state.closeCalls.length === 1;
    },
  },
}));

// Predicados drizzle simplificados: a rota usa and(eq(col, val)) / desc(col);
// os stubs mantêm a referência da coluna (o mock de @plutao/db usa nomes de
// campo reais), permitindo avaliar o filtro no mock de @/lib/db.
vi.mock("drizzle-orm", () => ({
  and: (...parts: unknown[]) => ({ __pred: "and", parts }),
  eq: (col: unknown, val: unknown) => ({ __pred: "eq", col, val }),
  desc: (col: unknown) => ({ __order: col }),
}));

vi.mock("@plutao/db", () => ({
  conversations: {
    __table: "conversations",
    id: "id",
    userId: "userId",
    botId: "botId",
    title: "title",
    updatedAt: "updatedAt",
  },
}));

function matchesPredicate(row: Row, pred: unknown): boolean {
  if (!pred || typeof pred !== "object") return true;
  const p = pred as { __pred?: string; col?: unknown; val?: unknown; parts?: unknown[] };
  if (p.__pred === "and") return (p.parts ?? []).every((part) => matchesPredicate(row, part));
  if (p.__pred === "eq") return row[String(p.col)] === p.val;
  return true;
}

vi.mock("@/lib/db", () => {
  const chain = (rows: Row[]) => ({
    limit: (n: number) => Promise.resolve(rows.slice(0, n)),
    orderBy: (_spec: unknown) => chain(rows),
    then: (resolve: (v: Row[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject),
  });
  return {
    getDb: () => ({
      select: () => ({
        from: (_table: unknown) => ({
          where: (pred: unknown) =>
            chain(state.conversations.filter((row) => matchesPredicate(row, pred))),
        }),
      }),
      insert: () => ({
        values: (values: Row) => ({
          returning: async () => {
            state.seq += 1;
            const row = { id: `conv-${state.seq}`, ...values };
            state.conversations.push(row);
            return [row];
          },
        }),
      }),
    }),
  };
});

// O arquivo está em [id]/computer/__tests__/ — a rota testada é [id]/computer/route.ts.
// (../../route cairia em [id]/route.ts — GET/PATCH/DELETE do CRUD de bots, sem POST.)
import { DELETE, GET, POST } from "../route";

function call(method: "GET" | "POST" | "DELETE", botId: string) {
  const req = new Request(`http://localhost/api/bots/${botId}/computer`, { method });
  const params = Promise.resolve({ id: botId });
  if (method === "GET") return GET(req, { params });
  if (method === "POST") return POST(req, { params });
  return DELETE(req, { params });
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
  state.conversations = [];
  state.seq = 0;
  state.reserveCalls = [];
  state.closeCalls = [];
  state.viewByBot = null;
  state.failReserve = null;
  state.persistenceFail = false;
  seedBot();
});

describe("GET /api/bots/[id]/computer", () => {
  it("exige sessão", async () => {
    state.user = null;
    const res = await call("GET", "bot-1");
    expect(res.status).toBe(401);
  });

  it("responde 404 para bot de outro usuário (não 403)", async () => {
    seedBot({ id: "bot-alheio", userId: "user-2" });
    const res = await call("GET", "bot-alheio");
    expect(res.status).toBe(404);
  });

  it("devolve a view durável por bot com streamUrl quando a sessão está viva", async () => {
    state.viewByBot = {
      sessionId: "cmp-1",
      conversationId: "conv-1",
      botId: "bot-1",
      status: "ready",
      controller: "agent",
      activeElsewhere: false,
      unitsUsed: 3,
      unitsBudget: 1000,
      error: null,
      persist: { mode: "neon", degraded: false },
    };
    state.conversations.push({ id: "conv-1", botId: "bot-1", userId: "user-1", title: "Chat" });
    const res = await call("GET", "bot-1");
    const data = (await res.json()) as {
      computer: { status: string; botId: string | null; streamUrl: string | null; conversationId: string | null };
    };
    expect(res.status).toBe(200);
    expect(data.computer.status).toBe("ready");
    expect(data.computer.botId).toBe("bot-1");
    expect(data.computer.conversationId).toBe("conv-1");
    expect(data.computer.streamUrl).toBe("/api/computer/conv-1/screen/stream");
  });

  it("control plane durável indisponível → 503 (fail-closed)", async () => {
    state.persistenceFail = true;
    const res = await call("GET", "bot-1");
    expect(res.status).toBe(503);
    const data = (await res.json()) as { error: string };
    expect(data.error).toBe("PERSISTENCE_UNAVAILABLE");
  });
});

describe("POST /api/bots/[id]/computer", () => {
  it("responde 404 para bot de outro usuário", async () => {
    seedBot({ id: "bot-alheio", userId: "user-2" });
    const res = await call("POST", "bot-alheio");
    expect(res.status).toBe(404);
    expect(state.reserveCalls).toHaveLength(0);
  });

  it("bot arquivado NÃO liga computador (409) e nada é reservado", async () => {
    seedBot({ id: "bot-off", status: "archived", isArchived: true });
    const res = await call("POST", "bot-off");
    expect(res.status).toBe(409);
    const data = (await res.json()) as { error: string };
    expect(data.error).toBe("BOT_ARCHIVED");
    expect(state.reserveCalls).toHaveLength(0);
  });

  it("reserva com botId e cria a conversa de trabalho real quando não existe", async () => {
    expect(state.conversations).toHaveLength(0);
    const res = await call("POST", "bot-1");
    expect(res.status).toBe(200);
    expect(state.reserveCalls).toHaveLength(1);
    expect(state.reserveCalls[0]).toMatchObject({ userId: "user-1", botId: "bot-1" });
    expect(String(state.reserveCalls[0].conversationId)).toMatch(/^conv-/);
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]).toMatchObject({ botId: "bot-1", userId: "user-1" });
    const data = (await res.json()) as { chat: { id: string } | null };
    expect(data.chat?.id).toBe(String(state.reserveCalls[0].conversationId));
  });

  it("reusa a conversa de chat existente do bot (sem criar outra)", async () => {
    state.conversations.push({ id: "conv-existente", botId: "bot-1", userId: "user-1", title: "Chat" });
    const res = await call("POST", "bot-1");
    expect(res.status).toBe(200);
    expect(state.conversations).toHaveLength(1);
    expect(state.reserveCalls[0].conversationId).toBe("conv-existente");
  });

  it("SESSION_LIMIT → 409 com a mensagem de contexto do bot", async () => {
    state.failReserve = "SESSION_LIMIT";
    const res = await call("POST", "bot-1");
    expect(res.status).toBe(409);
    const data = (await res.json()) as { error: string; message: string };
    expect(data.error).toBe("SESSION_LIMIT");
    expect(data.message).toContain("bot");
  });

  it("CORRIDA arquivamento × reserva: gate do banco recusa com BOT_ARCHIVED → 409 (a checagem de rota viu o bot ativo)", async () => {
    // Simula a interleaving real: a rota leu o bot como ativo, mas o
    // arquivamento comitou antes do INSERT — o gate condicional (INSERT...
    // SELECT com EXISTS em agents) devolve 0 linhas → BOT_ARCHIVED.
    state.failReserve = "BOT_ARCHIVED";
    const res = await call("POST", "bot-1");
    expect(res.status).toBe(409);
    const data = (await res.json()) as { error: string; message: string };
    expect(data.error).toBe("BOT_ARCHIVED");
    expect(data.message).toContain("arquivado");
  });

  it("QUOTA_EXHAUSTED → 402", async () => {
    state.failReserve = "QUOTA_EXHAUSTED";
    const res = await call("POST", "bot-1");
    expect(res.status).toBe(402);
  });

  it("control plane durável indisponível → 503 e nenhum navegador aberto", async () => {
    state.persistenceFail = true;
    const res = await call("POST", "bot-1");
    expect(res.status).toBe(503);
    expect(state.conversations.filter((c) => c.title === undefined)).toHaveLength(0);
  });
});

describe("DELETE /api/bots/[id]/computer", () => {
  it("encerra APENAS a sessão do bot (por userId+botId)", async () => {
    const res = await call("DELETE", "bot-1");
    expect(res.status).toBe(200);
    expect(state.closeCalls[0]).toEqual({ userId: "user-1", botId: "bot-1" });
  });

  it("sem sessão ativa deste bot → 404", async () => {
    await call("DELETE", "bot-1"); // 1ª chamada fecha
    const res = await call("DELETE", "bot-1"); // 2ª: nada a fechar
    expect(res.status).toBe(404);
  });

  it("responde 404 para bot de outro usuário", async () => {
    seedBot({ id: "bot-alheio", userId: "user-2" });
    const res = await call("DELETE", "bot-alheio");
    expect(res.status).toBe(404);
    expect(state.closeCalls).toHaveLength(0);
  });
});
