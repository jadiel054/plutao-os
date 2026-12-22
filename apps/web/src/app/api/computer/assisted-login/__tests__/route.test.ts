/**
 * FATIA B — assisted-login por identidade do gate:
 * gate manual_login pendente recusa com 409 nomeado (ML nunca
 * automatiza); na retomada, o objetivo do run ativo vence o checkpoint
 * velho. gateView/recorder reais sobre FakeRunStore.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  attemptAssistedLogin: vi.fn(),
  getLatestCheckpoint: vi.fn(),
  resolveHumanIntervention: vi.fn(),
  resumeAfterHumanReturn: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: async () => ({ id: "user-1" }),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ id: "conv-1" }],
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    attachForAction: async () => null,
    ensureSession: async () => ({
      refreshPageInfo: async () => ({
        pageUrl: "https://dashboard.kiwify.com.br/login",
        pageTitle: "Entrar",
      }),
      snapshot: () => ({ pageUrl: "https://dashboard.kiwify.com.br/login" }),
    }),
  },
}));
vi.mock("@/lib/chat/assistedLogin", () => ({
  attemptAssistedLogin: h.attemptAssistedLogin,
}));
vi.mock("@/lib/chat/computerFlow", () => ({
  getLatestCheckpoint: h.getLatestCheckpoint,
  resolveHumanIntervention: h.resolveHumanIntervention,
}));
vi.mock("@/lib/chat/computerResume", () => ({
  resumeAfterHumanReturn: h.resumeAfterHumanReturn,
}));

import { POST } from "../route";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { setRunStoreForTests } from "@/lib/runs/runStore";
import { ensureRunForStep, recordGateOpened } from "@/lib/runs/runRecorder";

let store: FakeRunStore;

async function seedGate(input: {
  gateKind: "login_password" | "manual_login";
  pageUrl: string;
  objective: string;
}) {
  const run = await ensureRunForStep({
    userId: "user-1",
    botId: "bot-loja",
    conversationId: "conv-1",
    objective: input.objective,
    explicitNewRequest: true,
    store,
  });
  await recordGateOpened({
    conversationId: "conv-1",
    userId: "user-1",
    botId: "bot-loja",
    objective: input.objective,
    gateKind: input.gateKind,
    pageUrl: input.pageUrl,
    reason: "login pendente",
    run,
    store,
  });
  const gate = await store.getPendingGate(run.id);
  if (!gate) throw new Error("gate não abriu no setup");
  return { run, gate };
}

function postReq() {
  return new Request("http://localhost/api/computer/assisted-login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId: "conv-1", botId: "bot-loja" }),
  });
}

beforeEach(() => {
  store = new FakeRunStore();
  setRunStoreForTests(store);
  h.attemptAssistedLogin.mockReset();
  h.getLatestCheckpoint.mockReset();
  h.resolveHumanIntervention.mockReset();
  h.resolveHumanIntervention.mockResolvedValue(null);
  h.resumeAfterHumanReturn.mockReset();
  h.resumeAfterHumanReturn.mockResolvedValue({ resumed: true, reason: "resumed" });
});

describe("POST /api/computer/assisted-login (Fatia B)", () => {
  it("gate manual_login pendente → 409 manual_login_gate, nenhum login tentado", async () => {
    await seedGate({
      gateKind: "manual_login",
      pageUrl: "https://www.mercadolivre.com.br/login",
      objective: "ver afiliados no Mercado Livre",
    });
    const res = await POST(postReq());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.status).toBe("manual_login_gate");
    expect(h.attemptAssistedLogin).not.toHaveBeenCalled();
    expect(h.resumeAfterHumanReturn).not.toHaveBeenCalled();
  });

  it("objetivo do run ativo vence checkpoint velho na retomada; fecha por identidade", async () => {
    const { run, gate } = await seedGate({
      gateKind: "login_password",
      pageUrl: "https://dashboard.kiwify.com.br/login",
      objective: "ver produtos na Kiwify",
    });
    h.attemptAssistedLogin.mockResolvedValue({
      status: "logged_in",
      pageUrl: "https://dashboard.kiwify.com.br/produtos",
      detail: "ok",
    });
    h.getLatestCheckpoint.mockResolvedValue({
      objective: "objetivo velho do Mercado Livre",
    });
    const res = await POST(postReq());
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(h.resolveHumanIntervention).toHaveBeenCalledWith(
      "conv-1",
      "login feito com o cofre pelo card seguro",
      { runId: run.id, expectedGateId: gate.id }
    );
    const resumeArg = h.resumeAfterHumanReturn.mock.calls[0]?.[0] as {
      context: string;
      runId?: string | null;
      gateId?: string | null;
    };
    // PR-2: identidade do gate resolvido atravessa para o claim estável.
    expect(resumeArg.runId).toBe(run.id);
    expect(resumeArg.gateId).toBe(gate.id);
    expect(resumeArg.context).toContain("ver produtos na Kiwify");
    expect(resumeArg.context).not.toContain("Mercado Livre");
  });

  it("falha de leitura do gate → 503 gate_state_unavailable, nada tentado", async () => {
    await seedGate({
      gateKind: "login_password",
      pageUrl: "https://dashboard.kiwify.com.br/login",
      objective: "ver produtos na Kiwify",
    });
    store.failNextRead = new Error("conexão caiu");
    const res = await POST(postReq());
    expect(res.status).toBe(503);
    expect((await res.json()).status).toBe("gate_state_unavailable");
    expect(h.attemptAssistedLogin).not.toHaveBeenCalled();
  });
});
