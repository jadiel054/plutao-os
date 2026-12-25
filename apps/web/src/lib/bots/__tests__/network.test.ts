/**
 * Rede interna dos bots (0037) — guardas e persistência real.
 *
 * Banco simulado em memória com predicados de verdade (`eq`/`and` reais).
 * Garantias testadas:
 *  - envio valida corpo, remetente e destinatário server-side;
 *  - destinatário arquivado não recebe mensagens (RECIPIENT_ARCHIVED);
 *  - teto de mensagens por missão (anti-tempestade);
 *  - delegação valida objetivo, bot ativo e profundidade máxima em cadeia;
 *  - delegação é idempotente (chave bot:<id>:<key>), enfileira no runtime
 *    durável e registra a mensagem de delegação;
 *  - deduplicação não re-enfileira nem duplica mensagens.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  bots: {} as Record<string, Row>,
  botMessages: [] as Row[],
  missions: [] as Row[],
  conversations: [] as Row[],
  missionCreations: [] as Array<{ userId: string; input: Row }>,
  enqueues: [] as Row[],
  wakes: [] as string[],
  seq: 0,
}));

vi.mock("@/lib/bots/context", () => ({
  loadOwnedBot: async (id: string, userId: string, opts?: { includeArchived?: boolean }) => {
    const bot = state.bots[id];
    if (!bot || bot.userId !== userId) return null;
    if (!opts?.includeArchived && (bot.isArchived || bot.status === "archived")) return null;
    return bot;
  },
}));

vi.mock("@/lib/bots/runtime", () => ({
  serializeBotMissionContext: (ctx: string | null, bot: Row) =>
    `[perfil:${bot.id}]${ctx ? `\n${ctx}` : ""}`,
}));

vi.mock("@/lib/missions/createMissionRecord", () => ({
  createMissionRecord: vi.fn(async (userId: string, input: Row) => {
    state.missionCreations.push({ userId, input });
    state.seq += 1;
    return { mission: { id: `mission-${state.seq}`, status: "QUEUED" }, deduplicated: false };
  }),
}));

vi.mock("@/lib/runtime/durableJobs", () => ({
  enqueueMissionExecutionJob: vi.fn(async (opts: Row) => {
    state.enqueues.push(opts);
    return { execution: { id: "exec-1" }, job: { id: "job-1", status: "PENDING" } };
  }),
}));

vi.mock("@/lib/runtime/workerQueue", () => ({
  publishRuntimeWorkerWake: vi.fn(async (reason: string) => {
    state.wakes.push(reason);
  }),
}));

vi.mock("@/lib/runtime/model/resolveUserConfig", () => ({
  resolveUserBotCloudModelConfig: vi.fn(async () => ({ ok: true, model: "gpt-test" })),
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: unknown) => (row: Row) => row[col] === val,
  and:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.every((pred) => pred(row)),
  desc: (col: string) => ({ desc: col }),
  asc: (col: string) => ({ asc: col }),
  count: () => ({ count: true }),
}));

vi.mock("@plutao/db", () => ({
  agents: { __table: "agents" },
  botMessages: {
    __table: "botMessages",
    userId: "userId",
    missionId: "missionId",
    senderId: "senderId",
    kind: "kind",
    createdAt: "createdAt",
  },
  missions: { __table: "missions", context: "context", id: "id", userId: "userId", botId: "botId", conversationId: "conversationId" },
  conversations: { __table: "conversations", id: "id", userId: "userId" },
  runtimeJobs: { __table: "runtimeJobs" },
}));

vi.mock("@/lib/db", () => {
  const thenable = (rows: Row[]) =>
    Promise.resolve(rows) as unknown as Promise<Row[]> & { limit: (n: number) => Promise<Row[]> };
  const chain = (rows: Row[]) => ({
    limit: (n: number) => thenable(rows.slice(0, n)),
    orderBy: (_spec: unknown) => chain(rows),
    then: (
      resolve: (v: Row[]) => unknown,
      reject?: (e: unknown) => unknown
    ) => Promise.resolve(rows).then(resolve, reject),
  });
  const storeOf = (table: { __table: string }): Row[] => {
    if (table.__table === "botMessages") return state.botMessages;
    if (table.__table === "missions") return state.missions;
    if (table.__table === "conversations") return state.conversations;
    return [];
  };
  return {
    getDb: () => ({
      select: (selection?: Row) => ({
        from: (table: { __table: string }) => ({
          where: (pred: (row: Row) => boolean) => {
            const rows = storeOf(table).filter(pred);
            if (selection && "total" in selection) return thenable([{ total: rows.length }]);
            return chain(rows);
          },
        }),
      }),
      insert: (table: { __table: string }) => ({
        values: (values: Row) => ({
          returning: async () => {
            state.seq += 1;
            const row = { id: `row-${state.seq}`, ...values };
            storeOf(table).push(row);
            return [row];
          },
        }),
      }),
    }),
  };
});

import { sendNetworkMessage, delegateTaskToBot, NETWORK_LIMITS, withDelegationDepth } from "../network";

function seedActiveBot(over: Row = {}): Row {
  const bot = {
    id: "bot-1",
    userId: "user-1",
    name: "Vendas",
    kind: "bot",
    status: "active",
    isArchived: false,
    model: null,
    ...over,
  };
  state.bots[bot.id as string] = bot;
  return bot;
}

beforeEach(() => {
  state.bots = {};
  state.botMessages = [];
  state.missions = [];
  state.conversations = [];
  state.missionCreations = [];
  state.enqueues = [];
  state.wakes = [];
  state.seq = 0;
  seedActiveBot();
});

describe("sendNetworkMessage", () => {
  it("recusa corpo vazio, não-texto e corpo acima do teto", async () => {
    expect((await sendNetworkMessage({ userId: "user-1", sender: { kind: "nix" }, recipient: { kind: "user" }, body: "   " })).ok).toBe(false);
    expect((await sendNetworkMessage({ userId: "user-1", sender: { kind: "nix" }, recipient: { kind: "user" }, body: 42 })).ok).toBe(false);
    const long = await sendNetworkMessage({
      userId: "user-1",
      sender: { kind: "nix" },
      recipient: { kind: "user" },
      body: "x".repeat(NETWORK_LIMITS.maxBody + 1),
    });
    expect(long).toEqual({ ok: false, code: "INVALID_BODY" });
    expect(state.botMessages).toHaveLength(0);
  });

  it("recusa remetente bot inexistente e destinatário bot de outro usuário", async () => {
    const badSender = await sendNetworkMessage({
      userId: "user-1",
      sender: { kind: "bot", id: "ghost" },
      recipient: { kind: "user" },
      body: "olá",
    });
    expect(badSender).toEqual({ ok: false, code: "INVALID_SENDER" });

    state.bots["bot-alheio"] = { id: "bot-alheio", userId: "user-2", name: "Alheio", status: "active", isArchived: false };
    const crossUser = await sendNetworkMessage({
      userId: "user-1",
      sender: { kind: "nix" },
      recipient: { kind: "bot", id: "bot-alheio" },
      body: "olá",
    });
    expect(crossUser).toEqual({ ok: false, code: "INVALID_RECIPIENT" });
    expect(state.botMessages).toHaveLength(0);
  });

  it("recusa destinatário arquivado", async () => {
    seedActiveBot({ id: "bot-off", status: "archived", isArchived: true });
    const result = await sendNetworkMessage({
      userId: "user-1",
      sender: { kind: "nix" },
      recipient: { kind: "bot", id: "bot-off" },
      body: "olá",
    });
    expect(result).toEqual({ ok: false, code: "RECIPIENT_ARCHIVED" });
    expect(state.botMessages).toHaveLength(0);
  });

  it("aplica teto de mensagens por missão", async () => {
    for (let i = 0; i < NETWORK_LIMITS.maxMessagesPerMission; i += 1) {
      state.botMessages.push({ id: `m-${i}`, userId: "user-1", missionId: "mission-x" });
    }
    const result = await sendNetworkMessage({
      userId: "user-1",
      sender: { kind: "nix" },
      recipient: { kind: "bot", id: "bot-1" },
      body: "mais uma",
      missionId: "mission-x",
    });
    expect(result).toEqual({ ok: false, code: "MISSION_LIMIT_REACHED" });
  });

  it("persiste mensagem Nix→bot com remetente sem id e trilha completa", async () => {
    const result = await sendNetworkMessage({
      userId: "user-1",
      sender: { kind: "nix" },
      recipient: { kind: "bot", id: "bot-1" },
      kind: "status",
      subject: "Status",
      body: "Missão iniciada",
      missionId: "mission-1",
    });
    expect(result.ok).toBe(true);
    expect(state.botMessages).toHaveLength(1);
    const row = state.botMessages[0];
    expect(row.userId).toBe("user-1");
    expect(row.senderKind).toBe("nix");
    expect(row.senderId).toBeNull();
    expect(row.recipientKind).toBe("bot");
    expect(row.recipientId).toBe("bot-1");
    expect(row.kind).toBe("status");
    expect(row.missionId).toBe("mission-1");
  });
});

describe("delegateTaskToBot", () => {
  it("recusa objetivo inválido", async () => {
    expect((await delegateTaskToBot({ userId: "user-1", botId: "bot-1", objective: "  ", idempotencyKey: "k1" })).ok).toBe(false);
    expect(
      (await delegateTaskToBot({ userId: "user-1", botId: "bot-1", objective: "x".repeat(501), idempotencyKey: "k1" })).ok
    ).toBe(false);
  });

  it("recusa bot inexistente, arquivado e não ativo", async () => {
    expect(
      await delegateTaskToBot({ userId: "user-1", botId: "ghost", objective: "fazer algo útil", idempotencyKey: "k1" })
    ).toEqual({ ok: false, code: "BOT_NOT_FOUND" });

    seedActiveBot({ id: "bot-off", status: "archived", isArchived: true });
    expect(
      await delegateTaskToBot({ userId: "user-1", botId: "bot-off", objective: "fazer algo útil", idempotencyKey: "k1" })
    ).toEqual({ ok: false, code: "BOT_NOT_FOUND" });

    seedActiveBot({ id: "bot-draft", status: "draft" });
    expect(
      await delegateTaskToBot({ userId: "user-1", botId: "bot-draft", objective: "fazer algo útil", idempotencyKey: "k1" })
    ).toEqual({ ok: false, code: "BOT_NOT_ACTIVE" });

    expect(state.missionCreations).toHaveLength(0);
    expect(state.enqueues).toHaveLength(0);
  });

  it("bloqueia delegação em cadeia acima da profundidade máxima", async () => {
    state.missions.push({
      id: "mission-pai",
      userId: "user-1",
      context: withDelegationDepth(null, NETWORK_LIMITS.maxDelegationDepth),
    });
    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-1",
      objective: "subdelegar além do limite",
      parentMissionId: "mission-pai",
      idempotencyKey: "k1",
    });
    expect(result).toEqual({ ok: false, code: "DEPTH_LIMIT_REACHED" });
    expect(state.missionCreations).toHaveLength(0);
  });

  it("cria missão vinculada ao bot com perfil preservado, enfileira e registra delegação", async () => {
    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-1",
      objective: "Preparar relatório semanal",
      context: "Dados no workspace.",
      idempotencyKey: "key-abc",
    });
    expect(result.ok).toBe(true);
    expect(state.missionCreations).toHaveLength(1);
    const { userId, input } = state.missionCreations[0];
    expect(userId).toBe("user-1");
    expect(input.botId).toBe("bot-1");
    expect(input.idempotencyKey).toBe("bot:bot-1:key-abc");
    expect(String(input.context)).toContain("[perfil:bot-1]");
    expect(String(input.context)).toContain('"depth":1');
    expect(state.enqueues).toHaveLength(1);
    // O wake mission_enqueued é publicado dentro de
    // enqueueMissionExecutionJob (wakePendingJob) — o enqueue aqui é mockado,
    // então o wake não é observável nesta camada; o contrato é coberto por
    // durableJobsWake.test.ts.
    const delegation = state.botMessages.find((m) => m.kind === "delegation");
    expect(delegation?.recipientId).toBe("bot-1");
    expect(delegation?.body).toBe("Preparar relatório semanal");
  });

  it("delegação do chat nasce ligada à conversa do usuário (subagente visível)", async () => {
    state.conversations.push({ id: "conv-1", userId: "user-1" });
    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-1",
      objective: "Pesquisar preços para o chat",
      conversationId: "conv-1",
      idempotencyKey: "key-conv",
    });
    expect(result.ok).toBe(true);
    expect(state.missionCreations[0].input.conversationId).toBe("conv-1");
  });

  it("conversa de outro usuário nunca é ligada à delegação", async () => {
    state.conversations.push({ id: "conv-alheia", userId: "user-2" });
    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-1",
      objective: "Pesquisar preços para o chat",
      conversationId: "conv-alheia",
      idempotencyKey: "key-alheia",
    });
    expect(result.ok).toBe(true);
    expect(state.missionCreations[0].input.conversationId).toBeNull();
  });

  it("filha herda a conversa da missão-pai (delegação dentro de missão)", async () => {
    state.missions.push({
      id: "mission-pai",
      userId: "user-1",
      botId: null,
      context: null,
      conversationId: "conv-pai",
    });
    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-1",
      objective: "Parte especializada da tarefa",
      parentMissionId: "mission-pai",
      idempotencyKey: "key-filha",
    });
    expect(result.ok).toBe(true);
    expect(state.missionCreations[0].input.conversationId).toBe("conv-pai");
    expect(state.missionCreations[0].input.parentMissionId).toBe("mission-pai");
  });

  it("deduplicação não re-enfileira nem duplica mensagem de delegação", async () => {
    const { createMissionRecord } = await import("@/lib/missions/createMissionRecord");
    (createMissionRecord as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
      mission: { id: "mission-existing", status: "QUEUED" },
      deduplicated: true,
    }));
    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-1",
      objective: "Preparar relatório semanal",
      idempotencyKey: "key-abc",
    });
    expect(result).toMatchObject({ ok: true, deduplicated: true, jobId: "" });
    expect(state.enqueues).toHaveLength(0);
    expect(state.botMessages).toHaveLength(0);
  });
});
