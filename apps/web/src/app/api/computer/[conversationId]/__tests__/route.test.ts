/**
 * FATIA B — release com gateOutcome: "keep" devolve o controle SEM
 * resolver o gate e SEM retomar (resume.reason = "gate_kept");
 * ausente/"resolved" mantém o legado (resolve por identidade e agenda
 * a retomada). gateView/recorder reais sobre FakeRunStore.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  user: { id: "user-1" } as { id: string } | null,
  resolveHumanIntervention: vi.fn(),
  resumeAfterHumanReturn: vi.fn(),
  emitted: [] as Array<{ state: string; detail?: string }>,
  cas: { ok: true, controller: "human" } as { ok: boolean; controller: string; reason?: string },
  ensureSession: vi.fn(async () => null as unknown),
  takeCalls: 0,
  pageUrl: "https://dashboard.kiwify.com.br/produtos",
}));

vi.mock("next/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("next/server")>();
  return {
    ...original,
    // after() fora de request context lança; no teste executa já.
    after: (cb: () => Promise<void>) => {
      void cb();
    },
  };
});
vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: async () => h.user,
}));
vi.mock("@/app/api/conversations/[id]/route", () => ({
  checkConversationOwnership: async () => ({
    status: 200 as const,
    conversation: { id: "conv-1" },
  }),
}));
vi.mock("@/lib/chat/computer", () => ({
  emitComputerState: async (
    _conversationId: string,
    state: string,
    detail?: string
  ) => {
    h.emitted.push({ state, detail });
  },
  getComputerController: async () => "agent",
  releaseComputerControl: async () => "agent",
  takeComputerControl: async () => "human",
}));
vi.mock("@/lib/chat/computerFlow", () => ({
  resolveHumanIntervention: h.resolveHumanIntervention,
}));
vi.mock("@/lib/chat/computerResume", () => ({
  previewBrowserHandoff: async () => null,
  resumeAfterHumanReturn: h.resumeAfterHumanReturn,
}));
vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    activeFor: () => null,
    durableControllerState: async () => "agent",
    ensureSession: h.ensureSession,
    takeHumanControl: async () => {
      h.takeCalls += 1;
      return h.cas;
    },
    releaseToAgent: async () => (h.cas.ok ? { ok: true, controller: "agent" } : h.cas),
    attachForAction: async () => ({
      refreshPageInfo: async () => ({ pageUrl: h.pageUrl, pageTitle: "Kiwify" }),
      detectLoginDom: async () => ({
        visiblePasswordInputs: h.pageUrl.includes("/login") ? 1 : 0,
        visibleUsernameInputs: h.pageUrl.includes("/login") ? 1 : 0,
        visibleCodeInputs: 0,
        hasSubmit: true,
      }),
      close: async () => undefined,
    }),
  },
}));

import { POST } from "../route";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { setRunStoreForTests } from "@/lib/runs/runStore";
import {
  ensureRunForStep,
  recordGateOpened,
  recordTakeoverForConversation,
} from "@/lib/runs/runRecorder";

let store: FakeRunStore;

async function seedGateInTakeover() {
  const run = await ensureRunForStep({
    userId: "user-1",
    botId: null,
    conversationId: "conv-1",
    objective: "ver produtos na Kiwify",
    explicitNewRequest: true,
    store,
  });
  await recordGateOpened({
    conversationId: "conv-1",
    userId: "user-1",
    botId: null,
    objective: "ver produtos na Kiwify",
    gateKind: "login_password",
    pageUrl: "https://dashboard.kiwify.com.br/login",
    reason: "login pendente",
    run,
    store,
  });
  await recordTakeoverForConversation({
    conversationId: "conv-1",
    started: true,
    store,
  });
  const gate = await store.getPendingGate(run.id);
  if (!gate) throw new Error("gate não abriu no setup");
  return { run, gate };
}

function postReq(body: unknown) {
  return new NextRequest("http://localhost/api/computer/conv-1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const params = { params: Promise.resolve({ conversationId: "conv-1" }) };

beforeEach(() => {
  store = new FakeRunStore();
  setRunStoreForTests(store);
  h.user = { id: "user-1" };
  h.emitted.length = 0;
  h.resolveHumanIntervention.mockReset();
  h.resolveHumanIntervention.mockResolvedValue(null);
  h.resumeAfterHumanReturn.mockReset();
  h.resumeAfterHumanReturn.mockResolvedValue({ resumed: true, reason: "resumed" });
  h.cas = { ok: true, controller: "human" };
  h.ensureSession.mockReset();
  h.ensureSession.mockResolvedValue(null);
  h.takeCalls = 0;
  h.pageUrl = "https://dashboard.kiwify.com.br/produtos";
});

describe("POST release gateOutcome", () => {
  it("keep: gate segue pendente, run volta waiting_user, NÃO resolve nem retoma", async () => {
    const { run, gate } = await seedGateInTakeover();
    const res = await POST(
      postReq({ action: "release", gateOutcome: "keep" }),
      params
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.controller).toBe("agent");
    expect(body.gateOutcome).toBe("keep");
    expect(body.gate.id).toBe(gate.id);
    expect(body.resume).toMatchObject({ resumed: false, reason: "gate_kept" });
    expect(h.resolveHumanIntervention).not.toHaveBeenCalled();
    expect(h.resumeAfterHumanReturn).not.toHaveBeenCalled();
    expect((await store.getGate(gate.id))?.status).toBe("pending");
    expect((await store.getRun(run.id))?.status).toBe("waiting_user");
    expect(h.emitted.at(-1)?.state).toBe("waiting_human");
  });

  it("ausente com gate pendente: padrão seguro mantém a espera (Fatia D)", async () => {
    const { run, gate } = await seedGateInTakeover();
    const res = await POST(postReq({ action: "release" }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.gateOutcome).toBe("keep");
    expect(body.gate.id).toBe(gate.id);
    expect(body.resume).toMatchObject({ resumed: false, reason: "gate_kept" });
    expect(h.resolveHumanIntervention).not.toHaveBeenCalled();
    expect(h.resumeAfterHumanReturn).not.toHaveBeenCalled();
    expect((await store.getGate(gate.id))?.status).toBe("pending");
    expect((await store.getRun(run.id))?.status).toBe("waiting_user");
  });

  it("resolved explícito: resolve por identidade e agenda retomada", async () => {
    const { run, gate } = await seedGateInTakeover();
    const res = await POST(
      postReq({ action: "release", gateOutcome: "resolved" }),
      params
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.gateOutcome).toBe("resolved");
    expect(body.gate).toBeNull();
    expect(body.resume.reason).toBe("resume_scheduled");
    expect(h.resolveHumanIntervention).toHaveBeenCalledWith("conv-1", null, {
      runId: run.id,
      expectedGateId: gate.id,
    });
    expect(h.resumeAfterHumanReturn).toHaveBeenCalledWith(
      expect.objectContaining({ runId: run.id, gateId: gate.id })
    );
  });

  it("gateOutcome inválido → 400, nada muda", async () => {
    const { gate } = await seedGateInTakeover();
    const res = await POST(
      postReq({ action: "release", gateOutcome: "cancel" }),
      params
    );
    expect(res.status).toBe(400);
    expect((await store.getGate(gate.id))?.status).toBe("pending");
    expect(h.resumeAfterHumanReturn).not.toHaveBeenCalled();
  });
});

describe("POST takeover/release sem sessão (PR-4)", () => {
  it("takeover sessão caída reabre e assume nela", async () => {
    h.cas = { ok: false, controller: "agent", reason: "SESSION_NOT_FOUND" };
    h.ensureSession.mockResolvedValue({ id: "sessao-nova" });
    // Segunda chamada do CAS (após reabrir) sucede.
    const orig = h.cas;
    let calls = 0;
    h.ensureSession.mockImplementation(async () => {
      h.cas = { ok: true, controller: "human" };
      return { id: "sessao-nova" };
    });
    const res = await POST(postReq({ action: "takeover" }), params);
    expect(res.status).toBe(200);
    expect(h.ensureSession).toHaveBeenCalledTimes(1);
    expect(h.takeCalls).toBe(2);
    void orig; void calls;
  });

  it("takeover sem sessão e sem reabrir → 409 nomeado, sem evento fantasma", async () => {
    h.cas = { ok: false, controller: "agent", reason: "SESSION_NOT_FOUND" };
    const res = await POST(postReq({ action: "takeover" }), params);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("SESSION_NOT_FOUND");
    expect(h.emitted).toHaveLength(0);
  });

  it("resolved ainda na tela de login → espera mantida, não retoma", async () => {
    const { gate } = await seedGateInTakeover();
    h.pageUrl = "https://dashboard.kiwify.com.br/login";
    const res = await POST(
      postReq({ action: "release", gateOutcome: "resolved" }),
      params
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.gateOutcome).toBe("keep");
    expect(body.resume.reason).toBe("gate_kept");
    expect(h.resolveHumanIntervention).not.toHaveBeenCalled();
    expect(h.resumeAfterHumanReturn).not.toHaveBeenCalled();
    expect((await store.getGate(gate.id))?.status).toBe("pending");
  });
});
