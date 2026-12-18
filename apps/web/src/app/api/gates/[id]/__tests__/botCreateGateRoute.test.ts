/**
 * F3 do teste de fogo — POST /api/gates/[id] para system/bots.create.
 * Aprovar cria o bot de verdade (uma vez só) e anuncia na conversa;
 * recusar não cria nada; falha finaliza honesta. Banco e serviços são
 * simulados com estado, no padrão dos testes de rota existentes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type GateRow = Record<string, unknown> & { id: string; status: string };

const state = vi.hoisted(() => ({
  gates: new Map<string, GateRow>(),
  createBotCalls: [] as Array<{ userId: string; body: Record<string, unknown> }>,
  createBotResult: {
    ok: true,
    bot: { id: "bot-9", name: "Atlas" },
  } as Record<string, unknown>,
  announced: [] as Array<{ conversationId: string | null; text: string }>,
  finalized: [] as Array<{ gateId: string; ok: boolean; output?: string | null; error?: string | null }>,
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => ({ id: "user-1" }),
}));

vi.mock("@/lib/connectors/gates", () => ({
  getWriteGate: async (id: string, userId: string) => {
    const gate = state.gates.get(id);
    return gate && gate.userId === userId ? gate : null;
  },
  approveGate: async (id: string) => {
    const gate = state.gates.get(id);
    if (!gate || gate.status !== "pending") return null;
    gate.status = "approved";
    return gate;
  },
  markGateRejected: async (id: string) => {
    const gate = state.gates.get(id);
    if (!gate || gate.status !== "pending") return null;
    gate.status = "rejected";
    return gate;
  },
  finalizeGateExecution: async (
    gateId: string,
    _userId: string,
    outcome: { ok: boolean; output?: string | null; error?: string | null }
  ) => {
    state.finalized.push({ gateId, ...outcome });
    const gate = state.gates.get(gateId);
    if (gate) gate.status = outcome.ok ? "executed" : "failed";
    return gate ?? null;
  },
  failUnconsumedGate: async () => null,
  listPendingGates: async () =>
    [...state.gates.values()].filter((gate) => gate.status === "pending"),
  createWriteGate: async () => {
    throw new Error("não usado neste teste");
  },
}));

vi.mock("@/lib/bots/createBot", () => ({
  createBotForUser: async (userId: string, body: Record<string, unknown>) => {
    state.createBotCalls.push({ userId, body });
    return state.createBotResult;
  },
}));

vi.mock("@/lib/chat/persistChatMessages", () => ({
  persistAssistantMessage: async (conversationId: string | null, text: string) => {
    state.announced.push({ conversationId, text });
  },
  persistMessagePair: async () => undefined,
}));

// Módulos pesados da rota que este fluxo não usa: stubs mínimos.
vi.mock("@/lib/runtime/tools/github", () => ({ runGithub: vi.fn() }));
vi.mock("@/lib/runtime/tools/vercel", () => ({ runVercel: vi.fn() }));
vi.mock("@/lib/runtime/tools/cloudflare", () => ({ runCloudflare: vi.fn() }));
vi.mock("@/lib/runtime/tools/render", () => ({ runRender: vi.fn() }));
vi.mock("@/lib/runtime/tools/supabase", () => ({ runSupabase: vi.fn() }));
vi.mock("@/lib/runtime/tools/telegram", () => ({ runTelegram: vi.fn() }));
vi.mock("@/lib/runtime/tools/artemis", () => ({ runArtemis: vi.fn() }));
vi.mock("@/lib/runtime/tools/automation", () => ({ runAutomationExecutor: vi.fn() }));
vi.mock("@/lib/mcp/customServers", () => ({ callCustomMcpTool: vi.fn() }));
vi.mock("@/lib/cockpit/runAutonomousMissionServer", () => ({
  runAutonomousMissionServer: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ getDb: () => ({}) }));
vi.mock("@plutao/db", () => ({ missions: { id: "id", userId: "userId", evidence: "evidence" } }));
vi.mock("drizzle-orm", () => ({ and: (...args: unknown[]) => args, eq: () => true }));
vi.mock("@/lib/missions/ownership", () => ({ parseEvidence: () => [] }));
vi.mock("@/lib/runtime/service", () => ({ getOwnedExecution: async () => null }));
vi.mock("@/lib/runtime/durableJobs", () => ({
  releaseRuntimeJobAfterApproval: async () => null,
}));
vi.mock("@/lib/missions/missionApproval", () => ({
  MISSION_BATCH_CAPABILITY: "mission_batch",
}));
vi.mock("@/lib/runtime/workerQueue", () => ({ publishRuntimeWorkerWake: vi.fn() }));
vi.mock("@/lib/chat/buildJobs", () => ({
  enqueueChatBuildJob: vi.fn(),
  resumeChatBuildAfterGate: vi.fn(async () => undefined),
}));

import { POST } from "../route";

function seedGate(over: Record<string, unknown> = {}) {
  const gate: GateRow = {
    id: "gate-1",
    userId: "user-1",
    missionId: null,
    executionId: null,
    provider: "system",
    capability: "bots.create",
    target: "Atlas",
    summary: 'Criar o bot "Atlas" para cuidar da loja',
    payload: { name: "Atlas", purpose: "cuidar da loja", conversationId: "conv-1" },
    status: "pending",
    expiresAt: new Date(Date.now() + 60_000),
    ...over,
  };
  state.gates.set(gate.id, gate);
  return gate;
}

function decide(id: string, decision: string) {
  return POST(
    new Request(`http://localhost/api/gates/${id}`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    }) as never,
    { params: Promise.resolve({ id }) }
  );
}

beforeEach(() => {
  state.gates.clear();
  state.createBotCalls = [];
  state.createBotResult = { ok: true, bot: { id: "bot-9", name: "Atlas" } };
  state.announced = [];
  state.finalized = [];
});

describe("POST /api/gates/[id] — system/bots.create", () => {
  it("aprovar cria o bot, finaliza executado e anuncia com link", async () => {
    seedGate();
    const res = await decide("gate-1", "approve");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      status: "executed",
      bot: { id: "bot-9", name: "Atlas", path: "/bots/bot-9" },
    });
    expect(state.createBotCalls).toHaveLength(1);
    expect(state.createBotCalls[0].body).toMatchObject({
      name: "Atlas",
      description: "cuidar da loja",
    });
    expect(state.finalized).toEqual([
      { gateId: "gate-1", ok: true, output: 'Bot "Atlas" criado. Espaço do bot: /bots/bot-9' },
    ]);
    expect(state.announced).toHaveLength(1);
    expect(state.announced[0].conversationId).toBe("conv-1");
    expect(state.announced[0].text).toContain("/bots/bot-9");
  });

  it("idempotência: aprovar de novo não recria o bot", async () => {
    seedGate();
    await decide("gate-1", "approve");
    const res = await decide("gate-1", "approve");
    expect(res.status).toBe(409);
    expect(state.createBotCalls).toHaveLength(1);
  });

  it("recusar não cria nada e avisa na conversa", async () => {
    seedGate();
    const res = await decide("gate-1", "reject");
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("rejected");
    expect(state.createBotCalls).toHaveLength(0);
    expect(state.announced).toHaveLength(1);
    expect(state.announced[0].text).toContain("nada foi criado");
  });

  it("falha na criação (limite) finaliza como falha e avisa", async () => {
    seedGate();
    state.createBotResult = {
      ok: false,
      status: 403,
      error: "Você atingiu o limite de 50 bots. Arquive bots que não usa mais para liberar espaço.",
    };
    const res = await decide("gate-1", "approve");
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.status).toBe("failed");
    expect(state.gates.get("gate-1")?.status).toBe("failed");
    expect(state.announced[0].text).toContain("Nenhum bot novo foi criado");
  });

  it("gate inexistente responde 404 sem criar nada", async () => {
    const res = await decide("gate-x", "approve");
    expect(res.status).toBe(404);
    expect(state.createBotCalls).toHaveLength(0);
  });
});
