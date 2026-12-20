/**
 * Restos pós-E — fencing do passo tardio: stop/steer registrados
 * durante a ação descartam a saída tardia (sem gate, sem checkpoint,
 * sem intervenção), e stop anterior ao passo nem adquire sessão.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  isHumanInControl: vi.fn(),
  durableControllerState: vi.fn(),
  ensureSession: vi.fn(),
  attachForAction: vi.fn(async () => null),
  reserve: vi.fn(),
  durableViewForBot: vi.fn(),
  getLatestCheckpoint: vi.fn(),
  saveComputerCheckpoint: vi.fn(),
  requestHumanIntervention: vi.fn(),
  getPendingLoginIntervention: vi.fn(),
  supersedePendingLoginIntervention: vi.fn(),
}));

vi.mock("../buildRunner", () => ({
  isHumanInControl: h.isHumanInControl,
}));

vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    durableControllerState: h.durableControllerState,
    ensureSession: h.ensureSession,
    attachForAction: h.attachForAction,
    reserve: h.reserve,
    durableViewForBot: h.durableViewForBot,
  },
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [],
        }),
      }),
    }),
  }),
}));

vi.mock("../computerFlow", () => ({
  getLatestCheckpoint: h.getLatestCheckpoint,
  getPendingLoginIntervention: h.getPendingLoginIntervention,
  saveComputerCheckpoint: h.saveComputerCheckpoint,
  requestHumanIntervention: h.requestHumanIntervention,
  supersedePendingLoginIntervention: h.supersedePendingLoginIntervention,
}));

import { runComputerAgentStep } from "../computerAgentTool";
import type { ComputerSession } from "@/lib/computer/provider";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { appendRunEvent, setRunStoreForTests } from "@/lib/runs/runStore";
import { ensureRunForStep } from "@/lib/runs/runRecorder";

let store: FakeRunStore;

function fakeSession(
  id: string,
  overrides: Partial<ComputerSession> = {}
): ComputerSession {
  return {
    id,
    provider: "browserless",
    snapshot: () => ({
      sessionId: id,
      provider: "browserless",
      status: "ready" as const,
      controller: "agent" as const,
      createdAt: 0,
      leaseExpiresAt: 110_000,
      lastSeenAt: 0,
      unitsUsed: 0,
      error: null,
    }),
    connectionInfo: (screenEndpoint, inputEndpoint) => ({
      sessionId: id,
      provider: "browserless",
      status: "ready" as const,
      controller: "agent" as const,
      screenTransport: "sse-screencast-proxy" as const,
      screenEndpoint,
      inputEndpoint,
    }),
    compareAndSetController: () => false,
    executeAction: vi.fn(async () => ({
      pageUrl: "https://pt.wikipedia.org/wiki/Plut%C3%A3o",
      pageTitle: "Plutão – Wikipédia",
      isLogin: false,
    })),
    subscribeScreen: () => () => undefined,
    getLastFrame: () => null,
    reconnect: async () => undefined,
    close: async () => undefined,
    ...overrides,
  } as ComputerSession;
}

const BASE = { userId: "user-1", conversationId: "conv-1" };

beforeEach(() => {
  store = new FakeRunStore();
  setRunStoreForTests(store);
  h.isHumanInControl.mockReset().mockResolvedValue(false);
  h.durableControllerState.mockReset().mockResolvedValue("agent");
  h.ensureSession.mockReset();
  h.attachForAction.mockReset().mockResolvedValue(null);
  h.reserve.mockReset().mockResolvedValue({ ok: false });
  h.durableViewForBot.mockReset().mockResolvedValue({
    sessionId: null,
    conversationId: null,
    status: "offline",
    controller: "agent",
  });
  h.getLatestCheckpoint.mockReset().mockResolvedValue(null);
  h.saveComputerCheckpoint.mockReset().mockResolvedValue(undefined);
  h.requestHumanIntervention.mockReset().mockResolvedValue(undefined);
  h.getPendingLoginIntervention.mockReset().mockResolvedValue(null);
  h.supersedePendingLoginIntervention.mockReset().mockResolvedValue(undefined);
});


describe("runComputerAgentStep — fencing stop/steer", () => {
  it("stop no meio da ação: saída tardia descartada, sem gate/checkpoint", async () => {
    const session = fakeSession("s-1", {
      executeAction: vi.fn(async () => {
        // Usuário aperta Parar enquanto a navegação roda (~20s).
        const run = await store.findActiveRunForConversation("conv-1");
        await appendRunEvent(store, {
          runId: run!.id, epoch: run!.epoch, type: "run_stopped",
          actor: "user", advanceEpoch: true, payload: {},
        });
        return {
          pageUrl: "https://dashboard.kiwify.com.br/login",
          pageTitle: "Login", isLogin: true,
        };
      }),
    });
    h.ensureSession.mockResolvedValue(session);
    const result = await runComputerAgentStep({
      ...BASE,
      flowStartedAtMs: Date.now(),
      input: JSON.stringify({
        kind: "navigate", url: "https://dashboard.kiwify.com.br",
        objective: "ver produtos na Kiwify",
      }),
    });
    expect(result).toMatchObject({ ok: false, error: "STOPPED_BY_USER" });
    if (!result.ok) expect(result.message).toMatch(/pediu para parar/i);
    expect(h.requestHumanIntervention).not.toHaveBeenCalled();
    expect(h.saveComputerCheckpoint).not.toHaveBeenCalled();
    const run = await store.findLatestRunForConversation("conv-1");
    expect(run!.status).toBe("stopped");
    expect(await store.getPendingGate(run!.id)).toBeNull();
  });

  it("steer no meio da ação: gate da tarefa antiga não nasce", async () => {
    const session = fakeSession("s-1", {
      executeAction: vi.fn(async () => {
        const run = await store.findActiveRunForConversation("conv-1");
        await appendRunEvent(store, {
          runId: run!.id, epoch: run!.epoch, type: "message_queued",
          actor: "user", advanceEpoch: true,
          payload: { mode: "steer", preview: "muda o rumo" },
        });
        return {
          pageUrl: "https://dashboard.kiwify.com.br/login",
          pageTitle: "Login", isLogin: true,
        };
      }),
    });
    h.ensureSession.mockResolvedValue(session);
    const result = await runComputerAgentStep({
      ...BASE,
      flowStartedAtMs: Date.now(),
      input: JSON.stringify({
        kind: "navigate", url: "https://dashboard.kiwify.com.br",
        objective: "ver produtos na Kiwify",
      }),
    });
    expect(result).toMatchObject({ ok: false, error: "STEER_REDIRECTED" });
    expect(h.requestHumanIntervention).not.toHaveBeenCalled();
    expect(h.saveComputerCheckpoint).not.toHaveBeenCalled();
    const run = await store.findLatestRunForConversation("conv-1");
    expect(await store.getPendingGate(run!.id)).toBeNull();
  });

  it("stop antes do passo (lápide): nem adquire sessão nem executa", async () => {
    const flowStartedAtMs = Date.now();
    const run = await ensureRunForStep({
      userId: "user-1", botId: null, conversationId: "conv-1",
      objective: "tarefa", explicitNewRequest: true, store,
    });
    await appendRunEvent(store, {
      runId: run.id, epoch: run.epoch, type: "run_stopped",
      actor: "user", advanceEpoch: true, payload: {},
    });
    const result = await runComputerAgentStep({
      ...BASE,
      flowStartedAtMs,
      input: JSON.stringify({
        kind: "navigate", url: "https://example.com",
        objective: "abrir o site", explicitNewRequest: true,
      }),
    });
    expect(result).toMatchObject({ ok: false, error: "STOPPED_BY_USER" });
    expect(h.ensureSession).not.toHaveBeenCalled();
    expect(h.requestHumanIntervention).not.toHaveBeenCalled();
  });
});
