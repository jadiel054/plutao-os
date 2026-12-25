/**
 * Leitura dos subagentes da conversa: só delegação real aparece —
 * missão de bot sem delegação, bot condutor e conversa alheia ficam
 * fora; filha legada (sem conversation_id) entra pela árvore.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  conversations: [] as Row[],
  missions: [] as Row[],
  botMessages: [] as Row[],
  agents: [] as Row[],
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: unknown) => (row: Row) => row[col] === val,
  and:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.every((pred) => pred(row)),
  inArray: (col: string, vals: unknown[]) => (row: Row) => vals.includes(row[col]),
  isNotNull: (col: string) => (row: Row) => row[col] !== null && row[col] !== undefined,
  desc: (col: string) => ({ desc: col }),
}));

vi.mock("@plutao/db", () => {
  const table = (name: string, cols: string[]) =>
    Object.fromEntries([["__table", name], ...cols.map((col) => [col, col])]);
  return {
    conversations: table("conversations", ["id", "userId", "botId"]),
    missions: table("missions", [
      "id", "userId", "conversationId", "botId", "objective", "status",
      "currentState", "delegationRole", "parentMissionId", "evidence",
      "errors", "updatedAt",
    ]),
    botMessages: table("botMessages", ["id", "userId", "missionId", "kind", "body", "createdAt"]),
    agents: table("agents", ["id", "userId", "name", "avatar", "avatarUrl"]),
  };
});

vi.mock("@/lib/db", () => {
  const storeOf = (table: { __table: string }): Row[] =>
    (state as unknown as Record<string, Row[]>)[table.__table] ?? [];
  const chain = (rows: Row[]) => ({
    limit: (n: number) => Promise.resolve(rows.slice(0, n)),
    orderBy: (spec: { desc: string }) =>
      chain(
        [...rows].sort(
          (a, b) =>
            new Date(String(b[spec.desc] ?? 0)).getTime() -
            new Date(String(a[spec.desc] ?? 0)).getTime()
        )
      ),
    then: (resolve: (v: Row[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(rows).then(resolve, reject),
  });
  return {
    getDb: () => ({
      select: () => ({
        from: (table: { __table: string }) => ({
          where: (pred: (row: Row) => boolean) => chain(storeOf(table).filter(pred)),
        }),
      }),
    }),
  };
});

import { listConversationSubagents } from "../subagentActivityServer";

function missionRow(over: Row = {}): Row {
  return {
    id: "m-1",
    userId: "user-1",
    conversationId: "conv-1",
    botId: "bot-loja",
    objective: "Pesquisar preços",
    status: "EXECUTING",
    currentState: "EXECUTING",
    delegationRole: "pesquisa",
    parentMissionId: null,
    evidence: [],
    errors: [],
    updatedAt: new Date("2026-12-25T12:00:00Z"),
    ...over,
  };
}

beforeEach(() => {
  state.conversations = [{ id: "conv-1", userId: "user-1", botId: null }];
  state.missions = [];
  state.botMessages = [];
  state.agents = [
    { id: "bot-loja", userId: "user-1", name: "Bot Loja", avatar: null, avatarUrl: null },
    { id: "bot-vendas", userId: "user-1", name: "Vendas", avatar: null, avatarUrl: null },
  ];
});

describe("listConversationSubagents", () => {
  it("conversa alheia/inexistente retorna null (404 na rota)", async () => {
    expect(await listConversationSubagents("outro", "conv-1")).toBeNull();
    expect(await listConversationSubagents("user-1", "conv-x")).toBeNull();
  });

  it("sem delegação real, lista vazia — nenhum subagente inventado", async () => {
    // Missão de bot na conversa SEM pai e SEM mensagem de delegação:
    // pode ser missão criada pelo usuário, não subagente ajudando.
    state.missions = [missionRow()];
    expect(await listConversationSubagents("user-1", "conv-1")).toEqual([]);
  });

  it("delegação do chat (mensagem delegation) aparece executando com evidência", async () => {
    state.missions = [
      missionRow({
        evidence: [
          { type: "tool_result", producer: "runtime_executor", content: "tool:search → 12 anúncios" },
        ],
      }),
    ];
    state.botMessages = [
      { id: "msg-1", userId: "user-1", missionId: "m-1", kind: "delegation", body: "Pesquisar preços", createdAt: new Date() },
    ];
    const views = await listConversationSubagents("user-1", "conv-1");
    expect(views).toHaveLength(1);
    expect(views?.[0]).toMatchObject({ botName: "Bot Loja", state: "executando", task: "pesquisa" });
    expect(views?.[0].evidenceSummary).toContain("12 anúncios");
  });

  it("filha legada sem conversation_id entra pela árvore da missão da conversa", async () => {
    state.missions = [
      missionRow({ id: "m-pai", botId: null, objective: "Tarefa principal", delegationRole: null }),
      missionRow({
        id: "m-filha",
        conversationId: null,
        botId: "bot-vendas",
        parentMissionId: "m-pai",
        status: "COMPLETED",
        currentState: "COMPLETED",
        delegationRole: "roteiro",
      }),
    ];
    state.botMessages = [
      { id: "msg-2", userId: "user-1", missionId: "m-filha", kind: "report", body: "Roteiro pronto.", createdAt: new Date() },
    ];
    const views = await listConversationSubagents("user-1", "conv-1");
    expect(views).toHaveLength(1);
    expect(views?.[0]).toMatchObject({ botName: "Vendas", state: "concluído" });
    expect(views?.[0].resultSummary).toContain("Relatório de Vendas: Roteiro pronto.");
  });

  it("bot que conduz a conversa nunca vira subagente dela", async () => {
    state.conversations = [{ id: "conv-1", userId: "user-1", botId: "bot-loja" }];
    state.missions = [missionRow({ parentMissionId: "m-pai" })];
    expect(await listConversationSubagents("user-1", "conv-1")).toEqual([]);
  });

  it("missão delegada de outro usuário não vaza", async () => {
    state.missions = [missionRow({ userId: "outro", parentMissionId: "m-pai" })];
    expect(await listConversationSubagents("user-1", "conv-1")).toEqual([]);
  });
});
