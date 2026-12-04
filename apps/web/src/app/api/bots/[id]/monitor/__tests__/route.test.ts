/**
 * 0041 — /api/bots/[id]/monitor — monitor da sala identifica o computador
 * PELO BOT (durableViewForBot por userId+botId), nunca pela "conversa mais
 * recente", e expõe a árvore de delegação 0040 (missões-filhas).
 *
 * Garantias testadas:
 *  - isolamento: bot de outro usuário → 404 (nunca 403);
 *  - o computador é resolvido por durableViewForBot(user.id, botId);
 *  - streamUrl só existe com sessão viva e conversa real;
 *  - missão corrente + childMissions (0040) no payload;
 *  - falha de consulta da SESSÃO não derruba o monitor (sessionError
 *    explícito, computer null) — estado nunca vira sucesso falso;
 *  - falha de consulta do banco → 503 MONITOR_FAILED (fail-closed).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  user: { id: "user-1" } as { id: string } | null,
  bots: {} as Record<string, Row>,
  conversations: [] as Row[],
  missions: [] as Row[],
  sessionView: null as Row | null,
  sessionFail: false,
  dbFail: false,
  children: [] as Array<Row>,
  lastLookup: null as { userId: string; botId: string } | null,
  lastParentLookup: null as string | null,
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

vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    // O monitor DEVE consultar por (userId, botId) — nunca por conversa.
    durableViewForBot: async (userId: string, botId: string) => {
      state.lastLookup = { userId, botId };
      if (state.sessionFail) throw new Error("control plane indisponível");
      if (state.sessionView) return state.sessionView;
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
  },
}));

vi.mock("@/lib/bots/office", () => ({
  listChildMissions: async (_userId: string, parentMissionId: string) => {
    state.lastParentLookup = parentMissionId;
    return state.children;
  },
}));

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
  missions: {
    __table: "missions",
    id: "id",
    userId: "userId",
    botId: "botId",
    objective: "objective",
    status: "status",
    currentState: "currentState",
    delegationRole: "delegationRole",
    parentMissionId: "parentMissionId",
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
  const chain = (rows: Row[] | Promise<Row[]>) => ({
    limit: (n: number) => Promise.resolve(rows).then((r) => r.slice(0, n)),
    orderBy: (_spec: unknown) => chain(rows),
    then: (resolve: (v: Row[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject),
  });
  return {
    getDb: () => ({
      select: () => ({
        from: (table: Row | undefined) => ({
          where: (pred: unknown) => {
            if (state.dbFail) return chain(Promise.reject(new Error("neon down")));
            if (table?.__table === "conversations")
              return chain(state.conversations.filter((row) => matchesPredicate(row, pred)));
            if (table?.__table === "missions")
              return chain(state.missions.filter((row) => matchesPredicate(row, pred)));
            return chain([]);
          },
        }),
      }),
    }),
  };
});

import { GET } from "../route";

function call(botId: string) {
  const req = new Request(`http://localhost/api/bots/${botId}/monitor`);
  return GET(req, { params: Promise.resolve({ id: botId }) });
}

function seedBot(over: Row = {}): Row {
  const bot = {
    id: "bot-1",
    userId: "user-1",
    kind: "bot",
    name: "Dev",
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
  state.missions = [];
  state.sessionView = null;
  state.sessionFail = false;
  state.dbFail = false;
  state.children = [];
  state.lastLookup = null;
  state.lastParentLookup = null;
  seedBot();
});

describe("GET /api/bots/[id]/monitor", () => {
  it("exige sessão", async () => {
    state.user = null;
    const res = await call("bot-1");
    expect(res.status).toBe(401);
  });

  it("responde 404 para bot de outro usuário (nunca 403)", async () => {
    seedBot({ id: "bot-alheio", userId: "user-2" });
    const res = await call("bot-alheio");
    expect(res.status).toBe(404);
  });

  it("consulta a sessão SEMPRE por (userId, botId) — nunca por conversa", async () => {
    await call("bot-1");
    expect(state.lastLookup).toEqual({ userId: "user-1", botId: "bot-1" });
  });

  it("identifica o computador PELO BOT e monta streamUrl pela conversa real da sessão", async () => {
    state.sessionView = {
      sessionId: "cmp-9",
      conversationId: "conv-sessao",
      botId: "bot-1",
      status: "ready",
      controller: "agent",
      activeElsewhere: false,
      unitsUsed: 2,
      unitsBudget: 1000,
      error: null,
      persist: { mode: "neon", degraded: false },
    };
    // A conversa de chat do bot é OUTRA (a sessão NÃO é "a conversa mais recente").
    state.conversations.push({ id: "conv-chat", botId: "bot-1", userId: "user-1", title: "Chat" });
    const res = await call("bot-1");
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      computer: {
        status: string;
        botId: string | null;
        sessionId: string | null;
        conversationId: string | null;
        streamUrl: string | null;
      };
      mission: unknown;
      childMissions: unknown[];
    };
    expect(data.computer.sessionId).toBe("cmp-9");
    expect(data.computer.botId).toBe("bot-1");
    expect(data.computer.conversationId).toBe("conv-sessao");
    expect(data.computer.streamUrl).toBe("/api/computer/conv-sessao/screen/stream");
    expect(data.mission).toBeNull();
    expect(data.childMissions).toEqual([]);
  });

  it("sem sessão viva: status offline e streamUrl null (nunca tela falsa)", async () => {
    state.conversations.push({ id: "conv-chat", botId: "bot-1", userId: "user-1", title: "Chat" });
    const res = await call("bot-1");
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      computer: { status: string; streamUrl: string | null; conversationId: string | null };
    };
    expect(data.computer.status).toBe("offline");
    expect(data.computer.streamUrl).toBeNull();
    expect(data.computer.conversationId).toBeNull();
  });

  it("falha na consulta da SESSÃO não derruba o monitor: sessionError explícito e computer null", async () => {
    state.sessionFail = true;
    const res = await call("bot-1");
    expect(res.status).toBe(200);
    const data = (await res.json()) as { computer: unknown; sessionError: string | null };
    expect(data.computer).toBeNull();
    expect(data.sessionError).toBe("SESSION_LOOKUP_FAILED");
  });

  it("devolve missão corrente EXECUTING e childMissions da árvore 0040", async () => {
    state.missions.push({
      id: "m-1",
      botId: "bot-1",
      userId: "user-1",
      objective: "Loja virtual",
      status: "IN_PROGRESS",
      currentState: "EXECUTING",
      delegationRole: "dev",
      parentMissionId: "m-pai",
      updatedAt: new Date(),
    });
    state.children.push({
      id: "m-filha",
      botId: "bot-2",
      objective: "Telas",
      status: "RUNNING",
      currentState: "EXECUTING",
      delegationRole: "design",
      updatedAt: new Date(),
    });
    const res = await call("bot-1");
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      mission: {
        id: string;
        currentState: string;
        delegationRole: string | null;
        parentMissionId: string | null;
      } | null;
      childMissions: Array<{ id: string; delegationRole: string | null }>;
    };
    expect(data.mission?.id).toBe("m-1");
    expect(data.mission?.parentMissionId).toBe("m-pai");
    expect(data.childMissions).toHaveLength(1);
    expect(state.lastParentLookup).toBe("m-1");
    expect(data.childMissions[0].id).toBe("m-filha");
    expect(data.childMissions[0].delegationRole).toBe("design");
  });

  it("missões de outro bot não aparecem (filtro por botId+userId)", async () => {
    state.missions.push({
      id: "m-outro",
      botId: "bot-2",
      userId: "user-1",
      objective: "Outro",
      status: "IN_PROGRESS",
      currentState: "EXECUTING",
      delegationRole: null,
      parentMissionId: null,
      updatedAt: new Date(),
    });
    const res = await call("bot-1");
    const data = (await res.json()) as { mission: unknown };
    expect(data.mission).toBeNull();
  });

  it("falha de banco → 503 MONITOR_FAILED (não vira lista vazia/sucesso)", async () => {
    state.dbFail = true;
    const res = await call("bot-1");
    expect(res.status).toBe(503);
    const data = (await res.json()) as { error: string };
    expect(data.error).toBe("MONITOR_FAILED");
  });
});
