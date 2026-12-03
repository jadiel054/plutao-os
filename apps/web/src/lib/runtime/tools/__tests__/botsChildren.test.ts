/**
 * bots.children — acompanhamento da árvore de delegação (hierarquia 0040).
 *
 * Fluxos testados (revisão final da PR #218, §6.2):
 *  - Nix consulta a árvore e vê estados REAIS das missões-filhas;
 *  - todas as filhas terminais → sinaliza consolidação e lista falhas para
 *    redistribuir (com orientação de idempotencyKey NOVA);
 *  - ainda há filhas em execução → NÃO consolida;
 *  - ownership: missionId de outro usuário → MISSION_NOT_FOUND (e a consulta
 *    da árvore nunca é feita);
 *  - falha de consulta → LOOKUP_FAILED (fail-closed; nunca "sem filhas");
 *  - sem filhas → orienta usar bots.delegate;
 *  - sem missionId no contexto → NO_MISSION;
 *  - execução de bot (contexto "bot") usa a missão da execução como pai.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  missions: [] as Row[],
  executions: [] as Row[],
  agents: [] as Row[],
  failQueries: false,
  childSummaryCalls: [] as Array<{ userId: string; parentMissionId: string }>,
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
  delegateTaskToBot: vi.fn(),
  enqueueBotInboxProcessing: vi.fn(),
  listBotDirectory: vi.fn(async () => []),
  sendNetworkMessage: vi.fn(),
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

const getChildMissionSummary = vi.hoisted(() => vi.fn());

vi.mock("@/lib/bots/office", () => ({
  getChildMissionSummary,
  getOfficeOverview: vi.fn(),
}));

import { runBotsChildren } from "../botsNetwork";

/** Afirma ok e ESTREITA o tipo para acesso a `.output` sem casts. */
function expectOk(result: Awaited<ReturnType<typeof runBotsChildren>>) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("esperado ok:true");
  return result;
}

beforeEach(() => {
  state.missions = [];
  state.executions = [];
  state.agents = [];
  state.failQueries = false;
  state.childSummaryCalls = [];
  getChildMissionSummary.mockReset();
});

const NIX_CALLER = { userId: "user-1" } as const;

// Missão principal (do Nix: sem botId) pertencente ao usuário — o ownership da
// missão é validado ANTES da consulta da árvore.
function seedParentMission() {
  state.missions.push({ id: "mission-1", userId: "user-1", botId: null, status: "EXECUTING" });
}

function seedBotMission() {
  const mission = { id: "mission-1", userId: "user-1", botId: "bot-1", status: "EXECUTING" };
  state.missions.push(mission);
  state.executions.push({ id: "exec-1", userId: "user-1", missionId: mission.id });
  state.agents.push({ id: "bot-1", userId: "user-1", name: "Dev", memoryEnabled: true });
  return mission;
}

describe("runBotsChildren — hierarquia e consolidação (0040)", () => {
  it("Nix consulta a árvore e vê estados reais das filhas; com filha em execução NÃO consolida", async () => {
    seedParentMission();
    getChildMissionSummary.mockResolvedValue({
      children: [
        { id: "m-child-1", botId: "bot-dev", objective: "Estrutura técnica da loja", state: "RUNNING", delegationRole: "Desenvolvedor", updatedAt: null },
        { id: "m-child-2", botId: "bot-design", objective: "Identidade visual", state: "COMPLETED", delegationRole: "Designer", updatedAt: null },
      ],
      counts: { total: 2, running: 1, completed: 1, failed: 0, cancelled: 0 },
      allTerminal: false,
      needsAttention: [],
    });

    const result = expectOk(
      await runBotsChildren(JSON.stringify({ missionId: "mission-1" }), { ...NIX_CALLER })
    );

    expect(getChildMissionSummary).toHaveBeenCalledWith("user-1", "mission-1");
    expect(result.output).toContain("MISSÕES-FILHAS de mission-1 (2)");
    expect(result.output).toContain("EM EXECUÇÃO");
    expect(result.output).toContain("CONCLUÍDA");
    expect(result.output).toContain("papel: Desenvolvedor");
    expect(result.output).not.toContain("TODAS as missões-filhas terminaram");
    expect(result.output).toContain("Ainda há 1 missão(ões)-filha em execução");
  });

  it("todas as filhas terminais → consolidação sinalizada e falhas marcadas para redistribuição", async () => {
    seedParentMission();
    getChildMissionSummary.mockResolvedValue({
      children: [
        { id: "m-child-1", botId: "bot-dev", objective: "Estrutura técnica", state: "COMPLETED", delegationRole: null, updatedAt: null },
        { id: "m-child-2", botId: "bot-test", objective: "Validação do checkout", state: "FAILED", delegationRole: "Testador", updatedAt: null },
      ],
      counts: { total: 2, running: 0, completed: 1, failed: 1, cancelled: 0 },
      allTerminal: true,
      needsAttention: [
        { id: "m-child-2", botId: "bot-test", objective: "Validação do checkout", state: "FAILED", delegationRole: "Testador", updatedAt: null },
      ],
    });

    const result = expectOk(
      await runBotsChildren(JSON.stringify({ missionId: "mission-1" }), { ...NIX_CALLER })
    );

    expect(result.output).toContain("TODAS as missões-filhas terminaram");
    expect(result.output).toContain("FALHAS QUE EXIGEM AÇÃO");
    expect(result.output).toContain("idempotencyKey NOVA");
    expect(result.output).toContain("falhou/cancelou");
  });

  it("sem filhas → orienta usar bots.delegate com papel", async () => {
    seedParentMission();
    getChildMissionSummary.mockResolvedValue({
      children: [],
      counts: { total: 0, running: 0, completed: 0, failed: 0, cancelled: 0 },
      allTerminal: false,
      needsAttention: [],
    });

    const result = expectOk(
      await runBotsChildren(JSON.stringify({ missionId: "mission-1" }), { ...NIX_CALLER })
    );

    expect(result.output).toContain("Nenhuma missão-filha registrada");
    expect(result.output).toContain("bots.delegate");
  });

  it("ownership: missionId de outro usuário → MISSION_NOT_FOUND e a árvore NUNCA é consultada", async () => {
    state.missions.push({ id: "mission-alien", userId: "user-2", botId: null, status: "EXECUTING" });

    const result = await runBotsChildren(
      JSON.stringify({ missionId: "mission-alien" }),
      { ...NIX_CALLER }
    );

    expect(result.ok).toBe(false);
    expect((result as { error?: string }).error).toBe("MISSION_NOT_FOUND");
    expect(getChildMissionSummary).not.toHaveBeenCalled();
  });

  it("falha de consulta da missão → LOOKUP_FAILED (fail-closed, não 'sem filhas')", async () => {
    state.failQueries = true;

    const result = await runBotsChildren(
      JSON.stringify({ missionId: "mission-1" }),
      { ...NIX_CALLER }
    );

    expect(result.ok).toBe(false);
    expect((result as { error?: string }).error).toBe("LOOKUP_FAILED");
    expect(getChildMissionSummary).not.toHaveBeenCalled();
  });

  it("sem missionId no contexto e sem informar → NO_MISSION", async () => {
    const result = await runBotsChildren("{}", { ...NIX_CALLER });

    expect(result.ok).toBe(false);
    expect((result as { error?: string }).error).toBe("NO_MISSION");
    expect(getChildMissionSummary).not.toHaveBeenCalled();
  });

  it("execução de bot (contexto 'bot') usa a missão da execução como pai", async () => {
    const mission = seedBotMission();
    getChildMissionSummary.mockResolvedValue({
      children: [],
      counts: { total: 0, running: 0, completed: 0, failed: 0, cancelled: 0 },
      allTerminal: false,
      needsAttention: [],
    });

    const result = await runBotsChildren("{}", {
      userId: "user-1",
      executionId: "exec-1",
    });

    expect(getChildMissionSummary).toHaveBeenCalledWith("user-1", mission.id);
    expectOk(result);
  });

  it("execução inválida → recusa antes de qualquer consulta de árvore", async () => {
    state.executions.push({ id: "exec-alien", userId: "user-2", missionId: "mission-2" });

    const result = await runBotsChildren("{}", {
      userId: "user-1",
      executionId: "exec-alien",
    });

    expect(result.ok).toBe(false);
    expect((result as { error?: string }).error).toBe("SENDER_EXECUTION_NOT_FOUND");
    expect(getChildMissionSummary).not.toHaveBeenCalled();
  });
});
