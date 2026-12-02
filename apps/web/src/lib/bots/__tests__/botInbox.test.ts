/**
 * Fluxos de integração da rede interna + inbox durável + relatórios (0038).
 *
 * Banco simulado em memória com predicados reais (`eq`/`and`/`or`/`isNull`).
 * Fluxos cobertos (do briefing de integração):
 *  1. usuário → bot: mensagem persistida vira missão durável idempotente
 *     (idempotencyKey `inbox:<messageId>`) e é enfileirada no runtime;
 *  2. bot A → bot B: autoria da delegação resolvida da missão de origem;
 *  3. Nix → bot: remetente Nix; missão de outro usuário é recusada;
 *  4. falha de consulta da rede é SINALIZADA (ok:false) — nunca lista vazia;
 *  5. relatório final persistido pelo worker em sucesso E em falha,
 *     idempotente, com destinatário resolvido da origem real;
 *  6. fechamento do ciclo do inbox (processed/failed).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  bots: {} as Record<string, Row>,
  agents: [] as Row[],
  botMessages: [] as Row[],
  missions: [] as Row[],
  workspaceFiles: [] as Row[],
  executions: [] as Row[],
  runtimeJobs: [] as Row[],
  missionCreations: [] as Array<{ userId: string; input: Row }>,
  enqueues: [] as Row[],
  wakes: [] as string[],
  memories: [] as Array<{ botId: string; userId: string; input: Row }>,
  recalledMemories: [] as Array<{ botId: string; userId: string }>,
  failQueries: false,
  /** Simula o índice único parcial 0039 (um relatório por missão). */
  enforceReportUnique: false,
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
  serializeBotMissionContext: (ctx: string | null, bot: Row, opts?: { memories?: Row[] }) =>
    `[perfil:${bot.id}]${ctx ? `\n${ctx}` : ""}${opts?.memories?.length ? `\nmem:${opts.memories.length}` : ""}`,
}));

vi.mock("@/lib/bots/memories", () => ({
  recallBotMemories: vi.fn(async (botId: string, userId: string) => {
    state.recalledMemories.push({ botId, userId });
    return [{ id: "mem-1", content: "fato útil", kind: "confirmed", status: "active" }];
  }),
  addBotMemory: vi.fn(async (botId: string, userId: string, input: Row) => {
    state.memories.push({ botId, userId, input });
    state.seq += 1;
    return { ok: true, memory: { id: `memory-${state.seq}`, content: input.content, kind: input.kind } };
  }),
}));

vi.mock("@/lib/missions/createMissionRecord", () => ({
  createMissionRecord: vi.fn(async (userId: string, input: Row) => {
    state.missionCreations.push({ userId, input });
    state.seq += 1;
    const mission = { id: `mission-${state.seq}`, status: "QUEUED", ...input };
    state.missions.push(mission);
    return { mission, deduplicated: false };
  }),
}));

vi.mock("@/lib/runtime/durableJobs", () => ({
  enqueueMissionExecutionJob: vi.fn(async (opts: Row) => {
    state.enqueues.push(opts);
    state.seq += 1;
    // Espelha o comportamento real: o job durável é persistido em runtime_jobs
    // (é isso que a reconciliação da inbox consulta para reusar/reparar).
    state.runtimeJobs.push({
      id: `job-${state.seq}`,
      userId: opts.userId,
      missionId: opts.missionId,
      executionId: `exec-${state.seq}`,
      status: "PENDING",
    });
    return { execution: { id: `exec-${state.seq}` }, job: { id: `job-${state.seq}`, status: "PENDING" } };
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
  or:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.some((pred) => pred(row)),
  isNull: (col: string) => (row: Row) => row[col] == null,
  desc: (col: string) => ({ desc: col }),
  asc: (col: string) => ({ asc: col }),
  count: () => ({ count: true }),
}));

vi.mock("@plutao/db", () => ({
  agents: { __table: "agents", id: "id", userId: "userId", name: "name", memoryEnabled: "memoryEnabled" },
  botMessages: {
    __table: "botMessages",
    id: "id",
    userId: "userId",
    missionId: "missionId",
    senderId: "senderId",
    senderKind: "senderKind",
    senderLabel: "senderLabel",
    recipientId: "recipientId",
    recipientKind: "recipientKind",
    recipientLabel: "recipientLabel",
    kind: "kind",
    status: "status",
    processingMissionId: "processingMissionId",
    processedAt: "processedAt",
    createdAt: "createdAt",
  },
  missions: { __table: "missions", id: "id", userId: "userId", context: "context", botId: "botId" },
  runtimeJobs: {
    __table: "runtimeJobs",
    id: "id",
    userId: "userId",
    missionId: "missionId",
    executionId: "executionId",
  },
  botWorkspaceFiles: { __table: "botWorkspaceFiles" },
  executions: { __table: "executions", id: "id", userId: "userId", status: "status" },
}));

vi.mock("@/lib/db", () => {
  const thenable = (rows: Row[]) => Promise.resolve(rows) as unknown as Promise<Row[]>;
  const chain = (rows: Row[]) => ({
    limit: (n: number) => thenable(rows.slice(0, n)),
    orderBy: (_spec: unknown) => chain(rows),
    then: (resolve: (v: Row[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject),
  });
  const storeOf = (table: { __table: string }): Row[] => {
    if (table.__table === "botMessages") return state.botMessages;
    if (table.__table === "missions") return state.missions;
    if (table.__table === "botWorkspaceFiles") return state.workspaceFiles;
    if (table.__table === "executions") return state.executions;
    if (table.__table === "agents") return state.agents;
    if (table.__table === "runtimeJobs") return state.runtimeJobs;
    return [];
  };
  const guard = () => {
    if (state.failQueries) throw new Error("db off");
  };
  return {
    getDb: () => ({
      select: (selection?: Row) => ({
        from: (table: { __table: string }) => ({
          where: (pred: (row: Row) => boolean) => {
            guard();
            const rows = storeOf(table).filter(pred);
            if (selection && "total" in selection) return thenable([{ total: rows.length }]);
            return chain(rows);
          },
        }),
      }),
      insert: (table: { __table: string }) => ({
        values: (values: Row) => ({
          returning: async () => {
            guard();
            // Simulação do índice único parcial 0039: segundo insert de
            // relatório para a mesma missão é rejeitado pelo banco. O tick
            // determina a ordem FIFO dos dois inserts concorrentes.
            if (
              state.enforceReportUnique &&
              table.__table === "botMessages" &&
              values.kind === "report" &&
              values.missionId
            ) {
              await Promise.resolve();
              const clash = state.botMessages.some(
                (row) =>
                  row.kind === "report" &&
                  row.missionId === values.missionId &&
                  row.userId === values.userId
              );
              if (clash) throw new Error("bot_messages_report_mission_uidx");
            }
            state.seq += 1;
            const row = { id: `row-${state.seq}`, ...values };
            storeOf(table).push(row);
            return [row];
          },
        }),
      }),
      update: (table: { __table: string }) => ({
        set: (values: Row) => ({
          where: (pred: (row: Row) => boolean) => ({
            returning: async () => {
              guard();
              const store = storeOf(table);
              const matched = store.filter(pred);
              for (const row of matched) Object.assign(row, values);
              return matched;
            },
          }),
        }),
      }),
    }),
  };
});

import {
  delegateTaskToBot,
  enqueueBotInboxProcessing,
  listBotNetworkMessages,
  listUserNetworkMessages,
  markBotMessagesRead,
  NETWORK_LIMITS,
  sendNetworkMessage,
  settleInboxForMission,
  withDelegationDepth,
} from "../network";
import { persistBotMissionReport } from "../report";

function seedActiveBot(over: Row = {}): Row {
  const bot = {
    id: "bot-1",
    userId: "user-1",
    name: "Vendas",
    kind: "bot",
    status: "active",
    isArchived: false,
    model: null,
    memoryEnabled: true,
    ...over,
  };
  state.bots[bot.id as string] = bot;
  if (!state.agents.some((row) => row.id === bot.id)) {
    state.agents.push({ id: bot.id, userId: bot.userId, name: bot.name, memoryEnabled: bot.memoryEnabled });
  }
  return bot;
}

function seedUserMessage(over: Row = {}): Row {
  state.seq += 1;
  const message = {
    id: `msg-${state.seq}`,
    userId: "user-1",
    senderKind: "user",
    senderId: null,
    senderLabel: "Você",
    recipientKind: "bot",
    recipientId: "bot-1",
    recipientLabel: "Vendas",
    kind: "message",
    subject: "Tarefa",
    body: "Compile o relatório de vendas",
    missionId: null,
    status: "pending",
    processingMissionId: null,
    processedAt: null,
    createdAt: new Date(),
    ...over,
  };
  state.botMessages.push(message);
  return message;
}

beforeEach(() => {
  state.bots = {};
  state.agents = [];
  state.botMessages = [];
  state.missions = [];
  state.workspaceFiles = [];
  state.executions = [];
  state.runtimeJobs = [];
  state.missionCreations = [];
  state.enqueues = [];
  state.wakes = [];
  state.memories = [];
  state.recalledMemories = [];
  state.failQueries = false;
  state.enforceReportUnique = false;
  state.seq = 0;
  seedActiveBot();
});

describe("inbox durável da rede interna (entrega real)", () => {
  it("fluxo 1: mensagem do usuário para o bot vira missão durável idempotente enfileirada", async () => {
    const message = seedUserMessage();
    const result = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(result).toMatchObject({ ok: true, queued: true, deduplicated: false });

    // Missão criada vinculada ao bot com chave idempotente da mensagem.
    expect(state.missionCreations).toHaveLength(1);
    const { userId, input } = state.missionCreations[0];
    expect(userId).toBe("user-1");
    expect(input.botId).toBe("bot-1");
    expect(input.idempotencyKey).toBe(`inbox:${message.id}`);
    expect(String(input.context)).toContain("Compile o relatório de vendas");
    expect(String(input.context)).toContain('"depth":1'); // profundidade 0 + 1 do inbox

    // Enfileirada no runtime durável com wake do worker.
    expect(state.enqueues).toHaveLength(1);
    expect(state.enqueues[0].missionId).toBe(result.ok ? result.missionId : null);
    expect(state.wakes).toContain("mission_enqueued");

    // Item de inbox reivindicado (idempotente) e sem duplicação.
    const stored = state.botMessages[0];
    expect(stored.status).toBe("queued");
    expect(stored.processingMissionId).toBe(result.ok ? result.missionId : null);

    // Memória ativa do bot entrou no contexto (memoryEnabled=true).
    expect(state.recalledMemories).toHaveLength(1);
    expect(String(input.context)).toContain("mem:1");
  });

  it("reprocessar a mesma mensagem NÃO duplica missão nem enfileira de novo", async () => {
    const message = seedUserMessage();
    const first = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    const second = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(first).toMatchObject({ ok: true });
    expect(second).toMatchObject({ ok: true, deduplicated: true, queued: false });
    expect(state.missionCreations).toHaveLength(1);
    expect(state.enqueues).toHaveLength(1);
  });

  it("mensagem destinada a bot de OUTRO usuário não é processada (ownership)", async () => {
    const message = seedUserMessage({ userId: "user-2", recipientId: "bot-1" });
    const result = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(result).toEqual({ ok: false, code: "MESSAGE_NOT_FOUND" });
    expect(state.missionCreations).toHaveLength(0);
  });

  it("anti-loop: mensagem em cadeia na profundidade máxima é descartada, não processada", async () => {
    state.missions.push({
      id: "mission-pai",
      userId: "user-1",
      botId: "bot-1",
      context: withDelegationDepth(null, NETWORK_LIMITS.maxDelegationDepth),
    });
    const message = seedUserMessage({ missionId: "mission-pai" });
    const result = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(result).toEqual({ ok: false, code: "DEPTH_LIMIT_REACHED" });
    expect(state.botMessages[0].status).toBe("dropped");
    expect(state.missionCreations).toHaveLength(0);
    expect(state.enqueues).toHaveLength(0);
  });

  it("fechamento do ciclo: settleInboxForMission marca processed/failed", async () => {
    const message = seedUserMessage();
    await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    const missionId = state.botMessages[0].processingMissionId as string;

    await settleInboxForMission("user-1", missionId, true);
    expect(state.botMessages[0].status).toBe("processed");
    expect(state.botMessages[0].processedAt).toBeInstanceOf(Date);

    await settleInboxForMission("user-1", missionId, false);
    expect(state.botMessages[0].status).toBe("failed");
  });
});

describe("consulta da rede interna sinaliza falha (nunca lista vazia silenciosa)", () => {
  it("fluxo: listBotNetworkMessages filtra por sender OU recipient no SQL", async () => {
    seedUserMessage({ senderKind: "user", recipientId: "bot-1" });
    seedUserMessage({ senderKind: "bot", senderId: "bot-1", recipientKind: "nix", recipientId: null, id: "msg-enviada" });
    seedUserMessage({ recipientId: "bot-2", id: "msg-outro-bot", senderKind: "user" });

    const result = await listBotNetworkMessages("bot-1", "user-1", 50);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.messages.map((m) => m.id).sort()).toEqual(["msg-enviada", result.messages.find((m) => m.id !== "msg-enviada")!.id].sort());
      expect(result.messages.some((m) => m.id === "msg-outro-bot")).toBe(false);
    }
  });

  it("falha de query retorna ok:false + QUERY_FAILED (histórico vazio ≠ erro)", async () => {
    state.failQueries = true;
    const bot = await listBotNetworkMessages("bot-1", "user-1", 50);
    expect(bot).toEqual({ ok: false, code: "QUERY_FAILED" });
    const user = await listUserNetworkMessages("user-1", 50);
    expect(user).toEqual({ ok: false, code: "QUERY_FAILED" });
    expect(state.botMessages).toHaveLength(0);
  });

  it("histórico realmente vazio retorna ok:true com lista vazia", async () => {
    const result = await listBotNetworkMessages("bot-1", "user-1", 50);
    expect(result).toEqual({ ok: true, messages: [] });
  });

  it("markBotMessagesRead continua funcionando (uso pela UI)", async () => {
    seedUserMessage();
    const marked = await markBotMessagesRead("bot-1", "user-1");
    expect(marked).toBe(1);
    expect(state.botMessages[0].readAt).toBeInstanceOf(Date);
  });
});

describe("autoria da delegação (missão de origem define o remetente)", () => {
  it("fluxo 3: Nix → Bot A registra Nix como remetente", async () => {
    seedActiveBot({ id: "bot-a", name: "Bot A" });
    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-a",
      objective: "Preparar relatório semanal",
      idempotencyKey: "k-nix",
    });
    expect(result).toMatchObject({ ok: true, sender: { kind: "nix", botId: null } });
    const delegation = state.botMessages.find((m) => m.kind === "delegation");
    expect(delegation?.senderKind).toBe("nix");
    expect(delegation?.senderId).toBeNull();
    expect(delegation?.recipientId).toBe("bot-a");
  });

  it("fluxo 2: Bot A → Bot B registra o bot executor como remetente", async () => {
    seedActiveBot({ id: "bot-a", name: "Bot A" });
    seedActiveBot({ id: "bot-b", name: "Bot B", memoryEnabled: false });
    state.missions.push({
      id: "mission-a",
      userId: "user-1",
      botId: "bot-a",
      context: withDelegationDepth(null, 0),
    });

    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-b",
      objective: "Subtarefa delegada pelo Bot A",
      parentMissionId: "mission-a",
      idempotencyKey: "k-a-b",
    });
    expect(result).toMatchObject({ ok: true, sender: { kind: "bot", botId: "bot-a" } });
    const delegation = state.botMessages.find((m) => m.kind === "delegation");
    expect(delegation?.senderKind).toBe("bot");
    expect(delegation?.senderId).toBe("bot-a");
    expect(delegation?.recipientId).toBe("bot-b");
    // subdelegação herda a profundidade da missão de origem (0) + 1
    expect(String(state.missionCreations[0].input.context)).toContain('"depth":1');
  });

  it("missão de origem de OUTRO usuário não autoriza delegação (PARENT_MISSION_NOT_FOUND)", async () => {
    seedActiveBot({ id: "bot-b", name: "Bot B" });
    state.missions.push({ id: "mission-alheia", userId: "user-2", botId: "bot-alheio", context: null });

    const result = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-b",
      objective: "tentar usar missão alheia",
      parentMissionId: "mission-alheia",
      idempotencyKey: "k-x",
    });
    expect(result).toEqual({ ok: false, code: "PARENT_MISSION_NOT_FOUND" });
    expect(state.missionCreations).toHaveLength(0);
    expect(state.botMessages).toHaveLength(0);
  });

  it("delegação idempotente não duplica mensagem", async () => {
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
    expect(result).toMatchObject({ ok: true, deduplicated: true });
    expect(state.botMessages).toHaveLength(0);
    expect(state.enqueues).toHaveLength(0);
  });
});

describe("relatório final operacional garantido pelo worker", () => {
  it("fluxo 3: missão de bot concluída persiste relatório 'report' para o Nix delegante", async () => {
    seedActiveBot({ id: "bot-a", name: "Bot A" });
    const delegated = await delegateTaskToBot({
      userId: "user-1",
      botId: "bot-a",
      objective: "Preparar relatório semanal",
      idempotencyKey: "k-report",
    });
    expect(delegated.ok).toBe(true);
    const missionId = delegated.ok ? delegated.missionId : "";

    state.missions.push({
      id: missionId,
      userId: "user-1",
      botId: "bot-a",
      objective: "Preparar relatório semanal",
      status: "COMPLETED",
      currentState: "COMPLETED",
      evidence: [{ label: "arquivo gerado", detail: "relatorio.md" }],
      errors: [],
      decisions: [{ title: "Usou dados do workspace" }],
      completedSteps: ["coletar dados", "escrever relatório"],
      pendingSteps: [],
    });
    state.workspaceFiles.push({
      id: "file-1",
      userId: "user-1",
      botId: "bot-a",
      path: "relatorio.md",
      size: 120,
      source: "mission",
      missionId,
    });

    const report = await persistBotMissionReport({ userId: "user-1", missionId, executionId: "exec-1" });
    expect(report).toMatchObject({ ok: true, skipped: false, recipientKind: "nix" });

    const reports = state.botMessages.filter((m) => m.kind === "report");
    expect(reports).toHaveLength(1);
    expect(reports[0].senderKind).toBe("bot");
    expect(reports[0].senderId).toBe("bot-a");
    expect(reports[0].recipientKind).toBe("nix");
    expect(reports[0].missionId).toBe(missionId);
    const body = String(reports[0].body);
    expect(body).toContain("Estado final: COMPLETED");
    expect(body).toContain("relatorio.md");
    expect(body).toContain("coletar dados");
  });

  it("fluxo 8: missão que FALHOU também gera relatório (estado real, erros e próximo passo)", async () => {
    const message = seedUserMessage();
    const delivered = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(delivered.ok).toBe(true);
    const missionId = state.botMessages[0].processingMissionId as string;

    state.missions.push({
      id: missionId,
      userId: "user-1",
      botId: "bot-1",
      objective: "Compile o relatório de vendas",
      status: "FAILED",
      currentState: "FAILED",
      evidence: [],
      errors: [{ step: "coletar dados", error: "fonte indisponível" }],
      decisions: [],
      completedSteps: [],
      pendingSteps: ["revalidar fonte"],
    });

    const report = await persistBotMissionReport({ userId: "user-1", missionId, note: "WORKER_EXCEPTION" });
    expect(report).toMatchObject({ ok: true, skipped: false, recipientKind: "user" });

    const reports = state.botMessages.filter((m) => m.kind === "report");
    expect(reports).toHaveLength(1);
    const body = String(reports[0].body);
    expect(body).toContain("Estado final: FAILED");
    expect(body).toContain("fonte indisponível");
    expect(body).toContain("revalidar fonte");
    expect(body).toContain("WORKER_EXCEPTION");

    // Ciclo do inbox fechado como failed.
    expect(state.botMessages.find((m) => m.id === message.id)?.status).toBe("failed");
  });

  it("relatório é idempotente: uma missão gera no máximo um relatório", async () => {
    state.missions.push({
      id: "mission-dup",
      userId: "user-1",
      botId: "bot-1",
      objective: "x",
      status: "COMPLETED",
      evidence: [],
      errors: [],
      decisions: [],
      completedSteps: [],
      pendingSteps: [],
    });
    const first = await persistBotMissionReport({ userId: "user-1", missionId: "mission-dup" });
    const second = await persistBotMissionReport({ userId: "user-1", missionId: "mission-dup" });
    expect(first).toMatchObject({ ok: true, skipped: false });
    expect(second).toMatchObject({ ok: true, skipped: true, reason: "ALREADY_REPORTED" });
    expect(state.botMessages.filter((m) => m.kind === "report")).toHaveLength(1);
  });

  it("missão do Nix (sem bot) e missão não terminal não geram relatório de bot", async () => {
    state.missions.push({ id: "mission-nix", userId: "user-1", botId: null, status: "COMPLETED" });
    expect(await persistBotMissionReport({ userId: "user-1", missionId: "mission-nix" })).toMatchObject({
      ok: true,
      skipped: true,
      reason: "NOT_A_BOT_MISSION",
    });

    state.missions.push({ id: "mission-running", userId: "user-1", botId: "bot-1", status: "EXECUTING" });
    expect(await persistBotMissionReport({ userId: "user-1", missionId: "mission-running" })).toMatchObject({
      ok: true,
      skipped: true,
      reason: "MISSION_NOT_TERMINAL",
    });
    expect(state.botMessages.filter((m) => m.kind === "report")).toHaveLength(0);
  });

  it("fluxo 9: relatório não é gerado para missão de outro usuário", async () => {
    state.missions.push({ id: "mission-alheia", userId: "user-2", botId: "bot-1", status: "COMPLETED" });
    expect(await persistBotMissionReport({ userId: "user-1", missionId: "mission-alheia" })).toMatchObject({
      ok: true,
      skipped: true,
      reason: "MISSION_NOT_FOUND",
    });
    expect(state.botMessages).toHaveLength(0);
  });
});

describe("isolamento da rede (cross-user)", () => {
  it("fluxo 9: mensagem persistida para bot de outro usuário é recusada", async () => {
    seedActiveBot({ id: "bot-alheio", userId: "user-2", name: "Alheio" });
    const result = await sendNetworkMessage({
      userId: "user-1",
      sender: { kind: "user", label: "Você" },
      recipient: { kind: "bot", id: "bot-alheio" },
      body: "tentativa cruzada",
    });
    expect(result).toEqual({ ok: false, code: "INVALID_RECIPIENT" });
    expect(state.botMessages).toHaveLength(0);
  });
});

describe("recuperação da inbox após falha de enqueue (nunca presa)", () => {
  it("fluxo 1: enqueue falhando APÓS o claim marca 'failed' e NUNCA reporta queued", async () => {
    const message = seedUserMessage();
    const { enqueueMissionExecutionJob } = await import("@/lib/runtime/durableJobs");
    (enqueueMissionExecutionJob as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      throw new Error("EXECUTION_NOT_CREATED");
    });

    const result = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });

    // Erro explícito: nada de "queued" sem job durável.
    expect(result).toEqual({ ok: false, code: "ENQUEUE_FAILED" });
    expect(state.missionCreations).toHaveLength(1); // missão criada antes do claim
    expect(state.enqueues).toHaveLength(0);
    const stored = state.botMessages[0];
    expect(stored.processingMissionId).toBe(state.missions[0].id); // reivindicada
    expect(stored.status).toBe("failed"); // estado real: sem job, marcada failed
  });

  it("fluxo 6: re-chamada posterior RECUPERA a entrega (re-enfileira idempotente e restaura 'queued')", async () => {
    const message = seedUserMessage();
    const { enqueueMissionExecutionJob } = await import("@/lib/runtime/durableJobs");
    (enqueueMissionExecutionJob as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      throw new Error("EXECUTION_NOT_CREATED");
    });
    await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(state.botMessages[0].status).toBe("failed");

    // Sem o mock de falha: a reconciliação repara a entrega.
    const recovered = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(recovered).toMatchObject({
      ok: true,
      missionId: state.missions[0].id,
      queued: true,
      deduplicated: false,
      repaired: true,
    });
    expect(state.enqueues).toHaveLength(1);
    expect(state.wakes).toContain("mission_enqueued");
    expect(state.botMessages[0].status).toBe("queued");
  });

  it("mensagem reivindicada com job durável EXISTENTE é deduplicada sem novo enqueue", async () => {
    const message = seedUserMessage();
    const first = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(first).toMatchObject({ ok: true, queued: true });
    expect(state.runtimeJobs).toHaveLength(1);

    const second = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(second).toMatchObject({ ok: true, deduplicated: true, queued: false, repaired: false });
    expect(state.enqueues).toHaveLength(1); // job reusado, nada re-enfileirado
    expect(state.missionCreations).toHaveLength(1);
    expect(state.botMessages[0].status).toBe("queued");
  });

  it("mensagem 'failed' defasada com job durável vivo é restaurada para 'queued' no reuso", async () => {
    const message = seedUserMessage();
    await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(state.runtimeJobs).toHaveLength(1);
    state.botMessages[0].status = "failed"; // defasagem simulada (falha transitória de lookup)

    const result = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(result).toMatchObject({ ok: true, deduplicated: true, queued: false });
    expect(state.enqueues).toHaveLength(1); // job existente reusado
    expect(state.botMessages[0].status).toBe("queued"); // ciclo real restaurado
  });

  it("mensagem já processada NUNCA volta como 'queued' (ALREADY_PROCESSED)", async () => {
    const message = seedUserMessage();
    await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    state.botMessages[0].status = "processed";

    const result = await enqueueBotInboxProcessing({ messageId: message.id as string, userId: "user-1" });
    expect(result).toEqual({ ok: false, code: "ALREADY_PROCESSED" });
    expect(state.enqueues).toHaveLength(1);
  });
});

describe("relatório final independente do limite de mensagens", () => {
  it("fluxo 3: relatório persiste mesmo com a missão já no teto de 30 mensagens", async () => {
    state.missions.push({
      id: "mission-cheia",
      userId: "user-1",
      botId: "bot-1",
      objective: "Missão no limite",
      status: "COMPLETED",
      evidence: [],
      errors: [],
      decisions: [],
      completedSteps: [],
      pendingSteps: [],
    });
    // 30 mensagens de comunicação já consumidas nesta missão (limite cheio).
    for (let i = 0; i < NETWORK_LIMITS.maxMessagesPerMission; i += 1) {
      state.botMessages.push({
        id: `msg-limit-${i}`,
        userId: "user-1",
        senderKind: "user",
        senderId: null,
        recipientKind: "bot",
        recipientId: "bot-1",
        kind: "message",
        body: `mensagem ${i}`,
        missionId: "mission-cheia",
        status: "processed",
        createdAt: new Date(),
      });
    }

    const report = await persistBotMissionReport({ userId: "user-1", missionId: "mission-cheia" });
    expect(report).toMatchObject({ ok: true, skipped: false });

    const reports = state.botMessages.filter((m) => m.kind === "report" && m.missionId === "mission-cheia");
    expect(reports).toHaveLength(1);
    expect(String(reports[0].body)).toContain("Estado final: COMPLETED");
  });

  it("fluxo 4: relatório idempotente sob DUAS tentativas concorrentes (índice único 0039)", async () => {
    state.missions.push({
      id: "mission-race",
      userId: "user-1",
      botId: "bot-1",
      objective: "Corrida de relatórios",
      status: "COMPLETED",
      evidence: [],
      errors: [],
      decisions: [],
      completedSteps: [],
      pendingSteps: [],
    });
    state.enforceReportUnique = true; // banco rejeita o 2º insert de report

    const [a, b] = await Promise.all([
      persistBotMissionReport({ userId: "user-1", missionId: "mission-race" }),
      persistBotMissionReport({ userId: "user-1", missionId: "mission-race" }),
    ]);
    const results = [a, b];

    // Ambos os workers terminam bem: um persiste, o outro reconhece o vencedor.
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.skipped)).toHaveLength(1);
    const loser = results.find((r) => r.ok && r.skipped);
    expect(loser).toMatchObject({ ok: true, skipped: true, reason: "ALREADY_REPORTED" });
    expect(state.botMessages.filter((m) => m.kind === "report" && m.missionId === "mission-race")).toHaveLength(1);
  });
});
