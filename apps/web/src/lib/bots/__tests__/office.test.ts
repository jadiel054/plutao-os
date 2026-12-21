/**
 * Escritório Digital (0040) — visão consolidada da equipe.
 *
 * Garantias testadas:
 *  - officeStatus deriva EXCLUSIVAMENTE de dados persistidos (missões,
 *    aprovações, falhas, delegações) — nunca aleatório;
 *  - hierarquia: missões com parentMissionId contam como delegações
 *    recebidas e alimentam "colaborando" e team.activeDelegations;
 *  - needsAttention prioriza aprovação pendente e falha sem execução ativa;
 *  - bots arquivados não entram em needsAttention nem nas métricas ativas;
 *  - FALHA DE BANCO PROPAGA — nunca uma equipe "vazia" falsa (a API devolve
 *    503 e a UI mostra erro, não escritório vazio).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  bots: [] as Row[],
  missions: [] as Row[],
  botMessages: [] as Row[],
  statuses: new Map<string, Row>(),
  failTable: null as string | null,
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: unknown) => (row: Row) => row[col] === val,
  and:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.every((pred) => pred(row)),
  desc: (col: string) => ({ desc: col }),
}));

vi.mock("@plutao/db", () => ({
  agents: { __table: "agents", userId: "userId", kind: "kind" },
  botMessages: { __table: "botMessages", userId: "userId", senderId: "senderId", kind: "kind" },
  missions: { __table: "missions", userId: "userId", parentMissionId: "parentMissionId" },
}));

vi.mock("@/lib/bots/status", () => ({
  getBotStatuses: async (ids: string[]) => {
    if (state.failTable === "statuses") throw new Error("status off");
    const out = new Map<string, Row>();
    for (const id of ids) {
      const status = state.statuses.get(id);
      if (status) out.set(id, status);
    }
    return out;
  },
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
    if (table.__table === "agents") return state.bots;
    if (table.__table === "missions") return state.missions;
    if (table.__table === "botMessages") return state.botMessages;
    return [];
  };
  return {
    getDb: () => ({
      select: () => ({
        from: (table: { __table: string }) => ({
          where: (pred: (row: Row) => boolean) => {
            if (state.failTable === table.__table) throw new Error(`db off: ${String(table.__table)}`);
            return chain(storeOf(table).filter(pred));
          },
        }),
      }),
    }),
  };
});

import { countActiveChildMissions, getOfficeOverview, listChildMissions } from "../office";

const HOUR = 60 * 60 * 1000;

function seedBot(over: Row = {}): Row {
  const bot = {
    id: "bot-1",
    userId: "user-1",
    kind: "bot",
    name: "Vendas",
    description: null,
    avatar: null,
    avatarUrl: null,
    handle: "vendas",
    autonomyLevel: "standard",
    memoryEnabled: true,
    isArchived: false,
    status: "active",
    updatedAt: new Date(),
    ...over,
  };
  state.bots.push(bot);
  return bot;
}

function emptyStatus(over: Row = {}): Row {
  return {
    availability: "available",
    runningMissions: 0,
    pendingApprovalMissions: 0,
    failedMissions: 0,
    completedMissions: 0,
    totalMissions: 0,
    lastReport: null,
    ...over,
  };
}

beforeEach(() => {
  state.bots = [];
  state.missions = [];
  state.botMessages = [];
  state.statuses = new Map();
  state.failTable = null;
});

describe("getOfficeOverview", () => {
  it("bot sem missões fica disponível e entra no total ativo", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus());
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots).toHaveLength(1);
    expect(overview.bots[0].officeStatus).toBe("disponivel");
    expect(overview.team).toMatchObject({ total: 1, active: 1, archived: 0, busy: 0, withProblems: 0 });
    expect(overview.needsAttention).toHaveLength(0);
  });

  it("missão em execução marca trabalhando; com submissão delegada marca colaborando", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus({ runningMissions: 1, availability: "busy" }));
    state.missions.push({
      id: "m1",
      userId: "user-1",
      botId: "bot-1",
      objective: "Pesquisar mercado",
      status: "EXECUTING",
      currentState: "EXECUTING",
      delegationRole: "Analista",
      parentMissionId: "m-pai",
      updatedAt: new Date(),
    });
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots[0].officeStatus).toBe("colaborando");
    expect(overview.bots[0].currentMission).toMatchObject({ id: "m1", delegationRole: "Analista" });
    expect(overview.bots[0].delegatedMissions).toBe(1);
    expect(overview.team.activeDelegations).toBe(1);
  });

  it("trabalhando quando executa sem submissão delegada", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus({ runningMissions: 1 }));
    state.missions.push({
      id: "m2",
      userId: "user-1",
      botId: "bot-1",
      objective: "Missão própria",
      status: "RUNNING",
      currentState: null,
      delegationRole: null,
      parentMissionId: null,
      updatedAt: new Date(),
    });
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots[0].officeStatus).toBe("trabalhando");
    expect(overview.bots[0].currentMission).toMatchObject({ id: "m2", currentState: "RUNNING" });
    expect(overview.bots[0].delegatedMissions).toBe(0);
  });

  it("aguardando_aprovacao e falha sem execução alimentam needsAttention", async () => {
    seedBot({ id: "bot-a", name: "A" });
    seedBot({ id: "bot-b", name: "B" });
    state.statuses.set("bot-a", emptyStatus({ pendingApprovalMissions: 1 }));
    state.statuses.set("bot-b", emptyStatus({ failedMissions: 2 }));
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots.find((b) => b.id === "bot-a")?.officeStatus).toBe("aguardando_aprovacao");
    expect(overview.bots.find((b) => b.id === "bot-b")?.officeStatus).toBe("problema");
    expect(overview.needsAttention).toEqual([
      { botId: "bot-a", name: "A", reason: "aguardando_aprovacao" },
      { botId: "bot-b", name: "B", reason: "falha_recente" },
    ]);
    expect(overview.team.withProblems).toBe(1);
  });

  it("bot com falha E execução ativa não é marcado como problema", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus({ failedMissions: 1, runningMissions: 1 }));
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots[0].officeStatus).toBe("trabalhando");
    expect(overview.needsAttention).toHaveLength(0);
  });

  it("conclusão recente (24h) marca concluiu; conclusão antiga não", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus({ completedMissions: 1 }));
    state.missions.push({
      id: "m3",
      userId: "user-1",
      botId: "bot-1",
      objective: "Entregar",
      status: "COMPLETED",
      currentState: "COMPLETED",
      delegationRole: null,
      parentMissionId: null,
      updatedAt: new Date(Date.now() - 2 * HOUR),
    });
    const recent = await getOfficeOverview("user-1");
    expect(recent.bots[0].officeStatus).toBe("concluiu");

    state.missions[0].updatedAt = new Date(Date.now() - 48 * HOUR);
    const old = await getOfficeOverview("user-1");
    expect(old.bots[0].officeStatus).toBe("disponivel");
  });

  it("bot arquivado: status arquivado, fora de needsAttention e das métricas ativas", async () => {
    seedBot({ id: "bot-off", name: "Off", isArchived: true, status: "archived" });
    seedBot({ id: "bot-on", name: "On" });
    state.statuses.set("bot-off", emptyStatus({ failedMissions: 3 }));
    state.statuses.set("bot-on", emptyStatus());
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots.find((b) => b.id === "bot-off")?.officeStatus).toBe("arquivado");
    expect(overview.needsAttention).toHaveLength(0);
    expect(overview.team).toMatchObject({ total: 2, active: 1, archived: 1 });
  });

  it("supervisão do Nix conta missões sem bot (execução e falha)", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus());
    state.missions.push(
      {
        id: "nix-run",
        userId: "user-1",
        botId: null,
        objective: "Coordenar",
        status: "RUNNING",
        currentState: "RUNNING",
        delegationRole: null,
        parentMissionId: null,
        updatedAt: new Date(),
      },
      {
        id: "nix-fail",
        userId: "user-1",
        botId: null,
        objective: "Falhou",
        status: "FAILED",
        currentState: "FAILED",
        delegationRole: null,
        parentMissionId: null,
        updatedAt: new Date(),
      }
    );
    const overview = await getOfficeOverview("user-1");
    expect(overview.nix).toMatchObject({ runningMissions: 1, failedMissions: 1 });
  });

  it("delegaçoes feitas por bots vêm de bot_messages kind=delegation", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus());
    state.botMessages.push(
      { id: "d1", userId: "user-1", senderId: "bot-1", kind: "delegation" },
      { id: "d2", userId: "user-1", senderId: "bot-1", kind: "delegation" },
      { id: "d3", userId: "user-1", senderId: "bot-1", kind: "message" }
    );
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots[0].delegationsMade).toBe(2);
  });

  it("FALHA DE BANCO PROPAGA (nunca equipe vazia falsa)", async () => {
    seedBot();
    state.failTable = "missions";
    await expect(getOfficeOverview("user-1")).rejects.toThrow("db off: missions");
    state.failTable = "agents";
    await expect(getOfficeOverview("user-1")).rejects.toThrow("db off: agents");
    state.failTable = "botMessages";
    await expect(getOfficeOverview("user-1")).rejects.toThrow("db off: botMessages");
  });
});

describe("listChildMissions / countActiveChildMissions", () => {
  it("lista apenas filhas da missão informada, do próprio usuário", async () => {
    state.missions.push(
      {
        id: "child-1",
        userId: "user-1",
        botId: "bot-1",
        objective: "Sub A",
        status: "SUCCEEDED",
        currentState: "COMPLETED",
        delegationRole: "Designer",
        parentMissionId: "parent-1",
        updatedAt: new Date(),
      },
      {
        id: "child-outro-user",
        userId: "user-2",
        botId: "bot-9",
        objective: "Alheia",
        status: "SUCCEEDED",
        currentState: "COMPLETED",
        delegationRole: null,
        parentMissionId: "parent-1",
        updatedAt: new Date(),
      },
      {
        id: "child-other-parent",
        userId: "user-1",
        botId: "bot-1",
        objective: "Outra árvore",
        status: "SUCCEEDED",
        currentState: "COMPLETED",
        delegationRole: null,
        parentMissionId: "parent-2",
        updatedAt: new Date(),
      }
    );
    const children = await listChildMissions("user-1", "parent-1");
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({ id: "child-1", delegationRole: "Designer" });
  });

  it("contador de submissões ativas ignora estados terminais", async () => {
    state.missions.push(
      {
        id: "c1",
        userId: "user-1",
        parentMissionId: "p1",
        status: "EXECUTING",
        currentState: "EXECUTING",
      },
      {
        id: "c2",
        userId: "user-1",
        parentMissionId: "p1",
        status: "SUCCEEDED",
        currentState: "COMPLETED",
      },
      {
        id: "c3",
        userId: "user-1",
        parentMissionId: "p1",
        status: "FAILED",
        currentState: "FAILED",
      }
    );
    expect(await countActiveChildMissions("user-1", "p1")).toBe(1);
    expect(await countActiveChildMissions("user-1", "p-inexistente")).toBe(0);
  });

  it("falha de banco propaga nos dois", async () => {
    state.failTable = "missions";
    await expect(listChildMissions("user-1", "p1")).rejects.toThrow("db off");
    await expect(countActiveChildMissions("user-1", "p1")).rejects.toThrow("db off");
  });
});

describe("getOfficeOverview — run conta como execução (bateria D)", () => {
  it("tarefa no navegador sem missão: 1 em execução, trabalhando agora", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus({
      availability: "busy",
      activeExecutions: 1,
      presence: {
        label: "esperando seu login na Kiwify", tone: "waiting", waitingLogin: true,
        executing: false, cancelledWait: false, runStatus: "waiting_user",
        objective: "entrar na Kiwify", lastGateClosed: null,
      },
    }));
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots[0].activeExecutions).toBe(1);
    expect(overview.bots[0].runningMissions).toBe(0);
    expect(overview.bots[0].officeStatus).toBe("aguardando_login");
    expect(overview.bots[0].presenceLabel).toBe("esperando seu login na Kiwify");
    expect(overview.bots[0].presenceObjective).toBe("entrar na Kiwify");
    expect(overview.team.busy).toBe(1);
  });

  it("tarefa do chat principal nomeia a origem no presenceObjective", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus({
      availability: "busy",
      activeExecutions: 1,
      presence: {
        label: "trabalhando no navegador", tone: "working", waitingLogin: false,
        executing: true, cancelledWait: false, runStatus: "running",
        objective: "ver produtos na Kiwify", lastGateClosed: null,
        objectiveOrigin: "tarefa do chat principal",
        runConversationId: "conv-principal",
      },
    }));
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots[0].presenceObjective).toBe(
      "tarefa do chat principal: ver produtos na Kiwify"
    );
    expect(overview.bots[0].presenceExecuting).toBe(true);
  });

  it("fantasma pós-cancelamento: disponível, 0 trabalhando", async () => {
    seedBot();
    state.statuses.set("bot-1", emptyStatus({
      availability: "available",
      activeExecutions: 0,
      presence: {
        label: "espera cancelada", tone: "idle", waitingLogin: false,
        executing: false, cancelledWait: true, runStatus: "running",
        objective: "entrar na Kiwify",
        lastGateClosed: { outcome: "cancelled", at: "2026-12-20T12:00:00Z" },
      },
    }));
    const overview = await getOfficeOverview("user-1");
    expect(overview.bots[0].officeStatus).toBe("disponivel");
    expect(overview.bots[0].activeExecutions).toBe(0);
    expect(overview.team.busy).toBe(0);
  });
});
