/**
 * F3 do teste de fogo — POST /api/chat com "crie um bot chamado X".
 * Abre o card de aprovação (pendingGate na resposta), não cria bot,
 * não chama o modelo e não afirma criação. Sem nome, pede o nome.
 * Repetir o pedido não duplica o card.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  gates: [] as Array<Record<string, unknown>>,
  seq: 0,
}));

vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: vi.fn().mockResolvedValue({
    id: "user-123",
    email: "test@plutao.app",
    name: "Jadiel",
    isGuest: false,
  }),
}));

vi.mock("@/lib/db", () => {
  const mockDb = {
    select: vi.fn().mockReturnThis(),
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    limit: vi.fn().mockImplementation(() => Promise.resolve([])),
    insert: vi.fn().mockReturnThis(),
    values: vi.fn().mockReturnThis(),
    returning: vi
      .fn()
      .mockImplementation(() => Promise.resolve([{ id: "conv-123", botId: null }])),
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  };
  return { getDb: () => mockDb };
});

vi.mock("@/lib/chat/connectorRuntime", () => ({
  loadConnectorRuntime: vi.fn().mockResolvedValue({
    connectors: [],
    systemBlock: "",
    githubConnected: false,
    githubLogin: null,
    vercelConnected: false,
    vercelLogin: null,
    vercelToken: null,
    supabaseConnected: false,
    telegramConnected: false,
    cloudflareConnected: false,
    renderConnected: false,
  }),
  runConnectedConnectorTools: vi.fn().mockResolvedValue({
    contextBlocks: [],
    github: { executed: false },
    vercel: { executed: false },
    suggestedFollowUps: [],
  }),
}));

vi.mock("@/lib/connectors/gates", () => ({
  listPendingGates: async () => state.gates.filter((gate) => gate.status === "pending"),
  createWriteGate: async (input: Record<string, unknown>) => {
    state.seq += 1;
    const gate = {
      id: `gate-${state.seq}`,
      status: "pending",
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      ...input,
    };
    state.gates.push(gate);
    return gate;
  },
  finalizeGateExecution: vi.fn(),
}));

vi.mock("@/lib/runtime/model/client", () => ({
  chatCompletion: vi.fn(async () => ({
    provider: "groq",
    model: "test-model",
    content: "Beleza, não crio bot nenhum agora.",
  })),
  streamChatCompletion: vi.fn(),
}));

vi.mock("@/lib/runtime/model/config", () => ({
  getModelConfig: () => ({ provider: "groq", apiKey: "test", model: "test-model" }),
}));

import { POST } from "../route";
import { NextRequest } from "next/server";
import { chatCompletion } from "@/lib/runtime/model/client";

function send(message: string) {
  return POST(
    new NextRequest("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    })
  );
}

beforeEach(() => {
  state.gates = [];
  state.seq = 0;
  vi.mocked(chatCompletion).mockClear();
});

describe("POST /api/chat — criar bot pelo chat", () => {
  it("abre o card de aprovação e não afirma bot criado", async () => {
    const res = await send("crie um bot chamado Atlas para cuidar da loja");
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.message.content).toContain("Atlas");
    expect(json.message.content).toContain("card de aprovação");
    expect(json.message.content).not.toMatch(/bot (foi )?criado|nasceu/i);
    expect(json.pendingGate).toMatchObject({
      provider: "system",
      capability: "bots.create",
      target: "Atlas",
      status: "pending",
      missionId: null,
    });
    expect(json.pendingGate.detail.known).toBe(true);
    expect(json.internalTool.name).toBe("system.bots.create");
    expect(json.trace.toolsExecuted).toContain("system.bots.create:gate_pendente");
    expect(json.trace.simulationBlocked).toBe(false);

    expect(state.gates).toHaveLength(1);
    expect(state.gates[0].executionId).toBeNull();
    expect(state.gates[0].payload).toEqual({
      name: "Atlas",
      purpose: "cuidar da loja",
      conversationId: "conv-123",
    });
    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it("repetir o pedido não duplica o card", async () => {
    await send("crie um bot chamado Atlas para cuidar da loja");
    const res = await send("crie um bot chamado Atlas para cuidar da loja");
    const json = await res.json();
    expect(state.gates).toHaveLength(1);
    expect(json.message.content).toContain("Já existe um card");
    expect(json.pendingGate.id).toBe(state.gates[0].id);
    expect(json.trace.toolsExecuted).toContain("system.bots.create:gate_ja_pendente");
  });

  it("sem nome pede o nome e não abre card", async () => {
    const res = await send("cria um bot para cuidar da loja");
    const json = await res.json();
    expect(json.message.content).toContain("preciso do nome");
    expect(json.pendingGate).toBeNull();
    expect(state.gates).toHaveLength(0);
    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it("negação não abre card: segue o fluxo normal da conversa", async () => {
    const res = await send("não crie um bot chamado Atlas");
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.message.content).toContain("não crio bot nenhum");
    expect(state.gates).toHaveLength(0);
    expect(chatCompletion).toHaveBeenCalled();
  });
});
