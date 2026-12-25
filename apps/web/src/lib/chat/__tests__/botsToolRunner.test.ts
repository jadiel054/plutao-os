/**
 * Runner de bots no Chat — detecção de intenção e execução real.
 *
 * As funções da rede interna são simuladas; o que se testa aqui é a detecção
 * (listar/status/mensagens/delegar em linguagem natural), a recusa quando não
 * há bot compatível, o pedido de argumentos faltantes e a chamada real de
 * `delegateTaskToBot` com bot resolvido do diretório.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  directory: [] as Array<Record<string, unknown>>,
  delegations: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/bots/network", () => ({
  listBotDirectory: vi.fn(async () => state.directory),
  listUserNetworkMessages: vi.fn(async () => []),
  delegateTaskToBot: vi.fn(async (input: Record<string, unknown>) => {
    state.delegations.push(input);
    return {
      ok: true,
      missionId: "mission-1",
      executionId: "exec-1",
      jobId: "job-1",
      status: "PENDING",
      deduplicated: false,
    };
  }),
}));

vi.mock("@/lib/bots/status", () => ({
  getBotOperationalStatus: vi.fn(async (botId: string) => ({
    botId,
    availability: "available",
    runningMissions: 0,
    pendingApprovalMissions: 0,
    failedMissions: 0,
    completedMissions: 2,
    totalMissions: 3,
    lastReport: null,
  })),
}));

import { detectAndExecuteBotsTool } from "../botsToolRunner";
import { delegateTaskToBot } from "@/lib/bots/network";

beforeEach(() => {
  state.directory = [
    {
      id: "bot-1",
      name: "Vendas",
      handle: "vendas.plutao.internal",
      description: "Bot de vendas",
      avatar: null,
      avatarUrl: null,
      tools: ["network"],
      status: "active",
      isArchived: false,
    },
  ];
  state.delegations = [];
});

describe("detectAndExecuteBotsTool", () => {
  it("ignora texto sem menção a bots", async () => {
    expect(await detectAndExecuteBotsTool({ text: "bom dia", userId: "user-1" })).toEqual({
      executed: false,
    });
  });

  it("lista a equipe de bots com nomes reais do diretório", async () => {
    const result = await detectAndExecuteBotsTool({
      text: "Quais bots eu tenho na equipe?",
      userId: "user-1",
    });
    expect(result.executed).toBe(true);
    expect(result.action).toBe("search");
    expect(result.contextText).toContain("Vendas");
  });

  it("consulta status operacional por bot nomeado", async () => {
    const result = await detectAndExecuteBotsTool({
      text: "Qual o status do bot Vendas?",
      userId: "user-1",
    });
    expect(result.executed).toBe(true);
    expect(result.action).toBe("status");
    expect(result.contextText).toContain("Vendas");
    expect(result.contextText).toContain("missões: 3 total");
  });

  it("delega de verdade com bot resolvido do diretório", async () => {
    const result = await detectAndExecuteBotsTool({
      text: 'Delegue ao bot "Vendas": preparar proposta comercial',
      userId: "user-1",
    });
    expect(result.executed).toBe(true);
    expect(result.action).toBe("delegate");
    expect(state.delegations).toHaveLength(1);
    expect(state.delegations[0].botId).toBe("bot-1");
    expect(state.delegations[0].objective).toBe("preparar proposta comercial");
  });

  it("delegação do chat carrega a conversa de origem (subagente visível nela)", async () => {
    const result = await detectAndExecuteBotsTool({
      text: 'Delegue ao bot "Vendas": preparar proposta comercial',
      userId: "user-1",
      conversationId: "conv-1",
    });
    expect(result.executed).toBe(true);
    expect(state.delegations[0].conversationId).toBe("conv-1");
  });

  it("pede argumentos faltantes em vez de inventar destino", async () => {
    const result = await detectAndExecuteBotsTool({
      text: "Delegue isso para um bot",
      userId: "user-1",
    });
    expect(result.executed).toBe(true);
    expect(result.missingArgs).toBe(true);
    expect(state.delegations).toHaveLength(0);
    expect(delegateTaskToBot).not.toHaveBeenCalled();
  });

  it("informa que não há bots ativos em vez de simular", async () => {
    state.directory = [];
    const result = await detectAndExecuteBotsTool({
      text: "Delegue ao bot Vendas: fazer algo",
      userId: "user-1",
    });
    expect(result.executed).toBe(true);
    expect(result.contextText).toContain("Nenhum bot ativo");
  });
});
