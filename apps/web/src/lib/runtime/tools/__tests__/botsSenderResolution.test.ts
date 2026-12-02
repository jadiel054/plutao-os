/**
 * Resolução de remetente FAIL-CLOSED (fase 3 de confiabilidade).
 *
 * Garantias testadas (fluxos 5 e 6 da revalidação):
 *  - execução inválida (executionId sem linha) → erro explícito, NENHUMA
 *    mensagem enviada e NUNCA atribuída ao Nix;
 *  - execução de OUTRO usuário → mesmo destino (ownership na resolução);
 *  - falha de consulta do banco → SENDER_LOOKUP_FAILED, sem envio;
 *  - contexto legítimo sem executionId (chamador real é o Nix) → nix_caller;
 *  - execução válida de missão sem bot → nix_execution (Nix de verdade);
 *  - execução válida de missão de bot → remetente bot com nome do diretório;
 *  - tools de workspace com execução inválida falham fechadas
 *    (SENDER_EXECUTION_NOT_FOUND ≠ NO_MISSION_BOT).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  missions: [] as Row[],
  executions: [] as Row[],
  agents: [] as Row[],
  failQueries: false,
  sentMessages: [] as Row[],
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
    return [];
  };
  return {
    getDb: () => ({
      select: () => ({
        from: (table: { __table: string }) => ({
          where: (pred: (row: Row) => boolean) => {
            if (state.failQueries) throw new Error("db off");
            return chain(storeOf(table).filter(pred));
          },
        }),
      }),
      insert: () => ({ values: () => ({ returning: async () => [] }) }),
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
    }),
  };
});

vi.mock("@/lib/bots/network", () => ({
  NETWORK_LIMITS: { maxDelegationDepth: 2, maxMessagesPerMission: 30, maxBody: 4000, maxSubject: 200, maxList: 200 },
  delegateTaskToBot: vi.fn(async (input: Row) => ({ ok: true, ...(input as object) })),
  enqueueBotInboxProcessing: vi.fn(),
  listBotDirectory: vi.fn(async () => [
    { id: "bot-1", name: "Vendas", handle: "vendas", description: null, tools: [], isArchived: false, status: "active" },
  ]),
  sendNetworkMessage: vi.fn(async (input: Row) => {
    state.sentMessages.push(input);
    return { ok: true, message: { id: "m-1" } };
  }),
}));

vi.mock("@/lib/bots/status", () => ({
  getBotOperationalStatus: vi.fn(async () => ({
    availability: "available",
    runningMissions: 0,
    completedMissions: 0,
    failedMissions: 0,
    totalMissions: 0,
    lastReport: null,
  })),
}));

vi.mock("@/lib/bots/memories", () => ({
  addBotMemory: vi.fn(),
}));

import {
  runBotsDelegate,
  runBotsMessage,
  runBotsStatus,
  runBotsWorkspaceList,
} from "../botsNetwork";

function seedBotExecution(over: Row = {}) {
  const mission = { id: "mission-1", userId: "user-1", botId: "bot-1", status: "EXECUTING", ...over };
  state.missions.push(mission);
  state.executions.push({ id: "exec-1", userId: "user-1", missionId: mission.id });
  state.agents.push({ id: "bot-1", userId: "user-1", name: "Vendas", memoryEnabled: true });
  return mission;
}

beforeEach(() => {
  state.missions = [];
  state.executions = [];
  state.agents = [];
  state.failQueries = false;
  state.sentMessages = [];
});

describe("resolução de remetente fail-closed", () => {
  it("fluxo 5: executionId inválido (sem execução) → erro explícito, NENHUMA mensagem enviada", async () => {
    const result = await runBotsMessage(
      JSON.stringify({ to: "nix", body: "olá" }),
      { executionId: "exec-inexistente", userId: "user-1" }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("SENDER_EXECUTION_NOT_FOUND");
    }
    expect(state.sentMessages).toHaveLength(0);
  });

  it("fluxo 5: execução de OUTRO usuário não vira Nix nem envia mensagem", async () => {
    state.executions.push({ id: "exec-alheia", userId: "user-2", missionId: "mission-alheia" });
    state.missions.push({ id: "mission-alheia", userId: "user-2", botId: "bot-alheio" });

    const result = await runBotsMessage(
      JSON.stringify({ to: "nix", body: "tentativa com execução alheia" }),
      { executionId: "exec-alheia", userId: "user-1" }
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("SENDER_EXECUTION_NOT_FOUND");
    }
    expect(state.sentMessages).toHaveLength(0);
  });

  it("fluxo 5: falha de consulta do banco → SENDER_LOOKUP_FAILED, sem envio (nunca Nix)", async () => {
    seedBotExecution();
    state.failQueries = true;

    const message = await runBotsMessage(
      JSON.stringify({ to: "nix", body: "durante outage do banco" }),
      { executionId: "exec-1", userId: "user-1" }
    );
    expect(message.ok).toBe(false);
    if (!message.ok) {
      expect(message.error).toBe("SENDER_LOOKUP_FAILED");
    }
    expect(state.sentMessages).toHaveLength(0);

    const delegate = await runBotsDelegate(
      JSON.stringify({ botId: "bot-1", objective: "sub-tarefa" }),
      { executionId: "exec-1", userId: "user-1" }
    );
    expect(delegate.ok).toBe(false);
    if (!delegate.ok) {
      expect(delegate.error).toBe("SENDER_LOOKUP_FAILED");
    }
  });

  it("contexto legítimo SEM executionId (chamador real é o Nix) → envia como Nix", async () => {
    const result = await runBotsMessage(
      JSON.stringify({ to: "user", body: "atualização do Nix" }),
      { userId: "user-1" }
    );
    expect(result.ok).toBe(true);
    expect(state.sentMessages).toHaveLength(1);
    expect(state.sentMessages[0].sender).toMatchObject({ kind: "nix" });
    expect(state.sentMessages[0].missionId).toBeNull();
  });

  it("execução válida de missão SEM bot → nix_execution legítimo (missão vinculada)", async () => {
    state.missions.push({ id: "mission-nix", userId: "user-1", botId: null, status: "EXECUTING" });
    state.executions.push({ id: "exec-nix", userId: "user-1", missionId: "mission-nix" });

    const result = await runBotsMessage(
      JSON.stringify({ to: "user", body: "status da missão do Nix" }),
      { executionId: "exec-nix", userId: "user-1" }
    );
    expect(result.ok).toBe(true);
    expect(state.sentMessages).toHaveLength(1);
    expect(state.sentMessages[0].sender).toMatchObject({ kind: "nix" });
    expect(state.sentMessages[0].missionId).toBe("mission-nix");
  });

  it("execução válida de missão de BOT → remetente é o bot do diretório", async () => {
    seedBotExecution();
    const result = await runBotsMessage(
      JSON.stringify({ to: "user", body: "relato do bot" }),
      { executionId: "exec-1", userId: "user-1" }
    );
    expect(result.ok).toBe(true);
    expect(state.sentMessages).toHaveLength(1);
    expect(state.sentMessages[0].sender).toMatchObject({ kind: "bot", id: "bot-1", label: "Vendas" });
    expect(state.sentMessages[0].missionId).toBe("mission-1");
  });

  it("bots.status com execução inválida falha fechada (não consulta status arbitrário)", async () => {
    const result = await runBotsStatus("{}", { executionId: "exec-inexistente", userId: "user-1" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("SENDER_EXECUTION_NOT_FOUND");
    }
  });

  it("workspace com execução inválida → SENDER_EXECUTION_NOT_FOUND (≠ NO_MISSION_BOT)", async () => {
    const result = await runBotsWorkspaceList("{}", { executionId: "exec-inexistente", userId: "user-1" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("SENDER_EXECUTION_NOT_FOUND");
    }
  });
});
