/**
 * Tools de workspace durável e memória durante a missão (0038).
 *
 * Usa a LIB REAL de workspace (sanitização de path real — traversal recusado)
 * sobre banco simulado em memória. Garantias testadas (fluxos 6, 7, 9, 10):
 *  - bot lê arquivo do próprio workspace durante a missão;
 *  - bot cria arquivo durante a missão com source "mission" + missionId;
 *  - arquivo persiste no workspace após a conclusão (banco, não efêmero);
 *  - sem bot na missão a tool falha (não há workspace "dono");
 *  - arquivo de outro bot/usuário não é acessível (filtro botId+userId);
 *  - bots.remember registra memória autorizada e respeita memoryEnabled.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  missions: [] as Row[],
  executions: [] as Row[],
  agents: [] as Row[],
  workspaceFiles: [] as Row[],
  memories: [] as Array<{ botId: string; userId: string; input: Row }>,
  seq: 0,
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
  agents: { __table: "agents", id: "id", userId: "userId", name: "name", memoryEnabled: "memoryEnabled" },
  executions: { __table: "executions", id: "id", userId: "userId", missionId: "missionId" },
  missions: { __table: "missions", id: "id", userId: "userId", botId: "botId" },
  botWorkspaceFiles: { __table: "botWorkspaceFiles", botId: "botId", userId: "userId", path: "path" },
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
    if (table.__table === "missions") return state.missions;
    if (table.__table === "executions") return state.executions;
    if (table.__table === "agents") return state.agents;
    if (table.__table === "botWorkspaceFiles") return state.workspaceFiles;
    return [];
  };
  return {
    getDb: () => ({
      select: () => ({
        from: (table: { __table: string }) => ({
          where: (pred: (row: Row) => boolean) => chain(storeOf(table).filter(pred)),
        }),
      }),
      insert: (table: { __table: string }) => ({
        values: (values: Row) => ({
          returning: async () => {
            state.seq += 1;
            const row = { id: `file-${state.seq}`, ...values };
            storeOf(table).push(row);
            return [row];
          },
          onConflictDoUpdate: ({ set }: { set: Row }) => ({
            returning: async () => {
              const store = storeOf(table);
              const existing = store.find(
                (row) => row.botId === values.botId && row.path === values.path
              );
              if (existing) {
                Object.assign(existing, set, { missionId: values.missionId, source: values.source });
                return [existing];
              }
              state.seq += 1;
              const row = { id: `file-${state.seq}`, ...values };
              store.push(row);
              return [row];
            },
          }),
        }),
      }),
    }),
  };
});

vi.mock("@/lib/bots/network", () => ({
  NETWORK_LIMITS: { maxDelegationDepth: 2, maxMessagesPerMission: 30, maxBody: 4000, maxSubject: 200, maxList: 200 },
  delegateTaskToBot: vi.fn(),
  enqueueBotInboxProcessing: vi.fn(),
  listBotDirectory: vi.fn(async () => []),
  sendNetworkMessage: vi.fn(),
}));

vi.mock("@/lib/bots/status", () => ({
  getBotOperationalStatus: vi.fn(),
}));

vi.mock("@/lib/bots/memories", () => ({
  addBotMemory: vi.fn(async (botId: string, userId: string, input: Row) => {
    state.memories.push({ botId, userId, input });
    return { ok: true, memory: { id: "mem-1", content: input.content, kind: input.kind } };
  }),
}));

import {
  runBotsRemember,
  runBotsWorkspaceList,
  runBotsWorkspaceRead,
  runBotsWorkspaceWrite,
} from "../botsNetwork";

function seedMissionExecution(over: Row = {}) {
  state.seq += 1;
  const mission = {
    id: `mission-${state.seq}`,
    userId: "user-1",
    botId: "bot-1",
    status: "EXECUTING",
    ...over,
  };
  state.missions.push(mission);
  const execution = { id: `exec-${state.seq}`, userId: "user-1", missionId: mission.id };
  state.executions.push(execution);
  state.agents.push({ id: "bot-1", userId: "user-1", name: "Vendas", memoryEnabled: true });
  return { mission, execution };
}

beforeEach(() => {
  state.missions = [];
  state.executions = [];
  state.agents = [];
  state.workspaceFiles = [];
  state.memories = [];
  state.seq = 0;
});

describe("workspace durável durante a missão", () => {
  it("fluxo 7: bot cria arquivo na missão e ele persiste no workspace (source mission)", async () => {
    const { mission } = seedMissionExecution();
    const result = await runBotsWorkspaceWrite(
      JSON.stringify({ path: "relatorios/vendas.md", content: "# Vendas\nDados verificados." }),
      { executionId: "exec-1", userId: "user-1" }
    );
    expect(result.ok).toBe(true);
    expect(state.workspaceFiles).toHaveLength(1);
    const file = state.workspaceFiles[0];
    expect(file.botId).toBe("bot-1");
    expect(file.userId).toBe("user-1");
    expect(file.path).toBe("relatorios/vendas.md");
    expect(file.source).toBe("mission");
    expect(file.missionId).toBe(mission.id);
  });

  it("fluxo 6: bot lê arquivo do próprio workspace durante a missão", async () => {
    seedMissionExecution();
    state.workspaceFiles.push({
      id: "f1",
      botId: "bot-1",
      userId: "user-1",
      path: "dados/vendas.csv",
      content: "mes,valor\njan,100",
      size: 20,
      source: "user",
      missionId: null,
    });
    const result = await runBotsWorkspaceRead(
      JSON.stringify({ path: "dados/vendas.csv" }),
      { executionId: "exec-1", userId: "user-1" }
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain("mes,valor");
      expect(result.output).toContain("dados/vendas.csv");
    }
  });

  it("fluxo 9: arquivo de outro bot/usuário não é acessível (isolamento por botId+userId)", async () => {
    seedMissionExecution();
    state.workspaceFiles.push({
      id: "f2",
      botId: "bot-2",
      userId: "user-1",
      path: "segredo.md",
      content: "conteúdo do outro bot",
      size: 22,
      source: "user",
    });
    state.workspaceFiles.push({
      id: "f3",
      botId: "bot-1",
      userId: "user-2",
      path: "alheio.md",
      content: "conteúdo de outro usuário",
      size: 24,
      source: "user",
    });
    const crossBot = await runBotsWorkspaceRead(JSON.stringify({ path: "segredo.md" }), {
      executionId: "exec-1",
      userId: "user-1",
    });
    expect(crossBot.ok).toBe(false);
    const crossUser = await runBotsWorkspaceRead(JSON.stringify({ path: "alheio.md" }), {
      executionId: "exec-1",
      userId: "user-1",
    });
    expect(crossUser.ok).toBe(false);
  });

  it("traversal e caminho absoluto são recusados (sanitizeWorkspacePath real)", async () => {
    seedMissionExecution();
    for (const bad of ["../etc/passwd", "/etc/passwd", "a/../../b", "arquivo\\nulo"]) {
      const result = await runBotsWorkspaceWrite(JSON.stringify({ path: bad, content: "x" }), {
        executionId: "exec-1",
        userId: "user-1",
      });
      expect(result.ok).toBe(false);
    }
    expect(state.workspaceFiles).toHaveLength(0);
  });

  it("missão sem bot (Nix) não tem workspace: NO_MISSION_BOT", async () => {
    seedMissionExecution({ botId: null });
    const result = await runBotsWorkspaceList("{}", { executionId: "exec-1", userId: "user-1" });
    expect(result.ok).toBe(false);
  });

  it("execução de outro usuário não resolve remetente (ownership)", async () => {
    seedMissionExecution();
    const result = await runBotsWorkspaceList("{}", { executionId: "exec-1", userId: "user-9" });
    expect(result.ok).toBe(false);
  });

  it("list retorna os arquivos do bot com tamanho e origem", async () => {
    seedMissionExecution();
    state.workspaceFiles.push(
      { id: "f1", botId: "bot-1", userId: "user-1", path: "a.md", size: 10, source: "user", missionId: null },
      { id: "f2", botId: "bot-1", userId: "user-1", path: "b.md", size: 20, source: "mission", missionId: "mission-1" }
    );
    const result = await runBotsWorkspaceList("{}", { executionId: "exec-1", userId: "user-1" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.output).toContain("a.md");
      expect(result.output).toContain("b.md");
    }
  });
});

describe("memória autorizada durante a missão (bots.remember)", () => {
  it("bot com memoryEnabled registra memória de trabalho com source mission", async () => {
    const { mission } = seedMissionExecution();
    const result = await runBotsRemember(
      JSON.stringify({ content: "Cliente X prefere relatórios às sextas.", kind: "confirmed" }),
      { executionId: "exec-1", userId: "user-1" }
    );
    expect(result.ok).toBe(true);
    expect(state.memories).toHaveLength(1);
    expect(state.memories[0]).toMatchObject({ botId: "bot-1", userId: "user-1" });
    expect(state.memories[0].input).toMatchObject({
      content: "Cliente X prefere relatórios às sextas.",
      kind: "confirmed",
      source: "mission",
      missionId: mission.id,
    });
  });

  it("memoryEnabled=false bloqueia o registro (MEMORY_DISABLED)", async () => {
    seedMissionExecution();
    const agent = state.agents.find((row) => row.id === "bot-1");
    if (agent) agent.memoryEnabled = false;
    const result = await runBotsRemember(
      JSON.stringify({ content: "fato útil" }),
      { executionId: "exec-1", userId: "user-1" }
    );
    expect(result.ok).toBe(false);
    expect(state.memories).toHaveLength(0);
  });

  it("conteúdo vazio é recusado (não armazena lixo nem dump de conversa)", async () => {
    seedMissionExecution();
    const result = await runBotsRemember(JSON.stringify({ content: "   " }), {
      executionId: "exec-1",
      userId: "user-1",
    });
    expect(result.ok).toBe(false);
    expect(state.memories).toHaveLength(0);
  });
});
