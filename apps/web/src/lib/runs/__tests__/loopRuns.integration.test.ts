/**
 * FATIA A — integração detector → loop (buildRunner) → computerAgentTool
 * → computerFlow → runs/run_events/gates, com fake fiel de banco.
 * Cenários R1–R3 no nível desta fatia: criação de run/eventos/gate a
 * partir dos caminhos reais. O que fica para depois, nomeado:
 * - Fatia B: card lendo `gates pending` (aqui o card velho continua
 *   sendo emitido em paralelo; a leitura não mudou).
 * - Fatia C: classificação de pedido novo pelo harness — frases como
 *   "não abra o Mercado Livre, abra a Kiwify" ainda caem na negação do
 *   detector velho; aqui o supersede é provado pelo passo determinístico
 *   explicitNewRequest que a rota já produz quando há URL alvo.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  navigatedUrls: [] as string[],
  emittedStates: [] as Array<{ state: string }>,
  currentUrl: null as string | null,
}));

function loginResultFor(url: string) {
  if (url.includes("mercadolivre")) {
    return {
      pageUrl: "https://www.mercadolivre.com.br/login?next=/afiliados",
      pageTitle: "Entrar",
      isLogin: true,
    };
  }
  return {
    pageUrl: "https://dashboard.kiwify.com.br/login?next=/produtos",
    pageTitle: "Entrar",
    isLogin: true,
  };
}

const fakeSession = {
  id: "s-1",
  provider: "browserless",
  snapshot: () => ({
    sessionId: "s-1",
    provider: "browserless",
    status: "ready",
    controller: "agent",
    createdAt: 0,
    leaseExpiresAt: 110_000,
    lastSeenAt: 0,
    unitsUsed: 0,
    error: null,
    pageUrl: h.currentUrl,
    pageTitle: "Entrar",
  }),
  connectionInfo: () => {
    throw new Error("não usado neste teste");
  },
  compareAndSetController: () => false,
  executeAction: async (action: { kind: string; url?: string }) => {
    if (action.kind === "navigate" && action.url) {
      h.navigatedUrls.push(action.url);
      h.currentUrl = loginResultFor(action.url).pageUrl;
      return loginResultFor(action.url);
    }
    return { pageUrl: h.currentUrl ?? undefined, pageTitle: "Entrar", isLogin: true };
  },
  readPage: async () => ({
    url: h.currentUrl,
    title: "Entrar",
    text: "Email Senha Entrar",
    elements: [],
  }),
  refreshPageInfo: async () => ({
    pageUrl: h.currentUrl,
    pageTitle: "Entrar",
  }),
  detectLoginDom: async () => null,
  clickElement: async () => ({ clicked: false, error: "sem elementos" }),
  typeIntoElement: async () => ({ typed: false, error: "sem elementos" }),
  subscribeScreen: () => () => undefined,
  getLastFrame: () => null,
  reconnect: async () => undefined,
  close: async () => undefined,
};

vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: {
    durableControllerState: async () => "agent",
    durableView: async () => ({ sessionId: "s-1", conversationId: null, status: "live", controller: "agent" }),
    durableViewForBot: async () => ({ sessionId: null, conversationId: null, status: "offline", controller: "agent" }),
    attachForAction: async () => null,
    ensureSession: async () => fakeSession,
    reserve: async () => ({ ok: true, session: fakeSession }),
    activeFor: () => null,
  },
}));

vi.mock("@/lib/chat/computer", () => ({
  emitComputerState: async (_conversationId: string, state: string) => {
    h.emittedStates.push({ state });
  },
  getComputerController: async () => "agent",
  tryAcquireConversationBuild: () => true,
  releaseConversationBuild: () => undefined,
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({ limit: async () => [] }),
          limit: async () => [],
        }),
      }),
    }),
  }),
}));

vi.mock("@/lib/events/appendConversationEvent", () => ({
  appendConversationEvent: async () => null,
  emitAction: async () => undefined,
  emitObservation: async () => undefined,
}));

vi.mock("@/lib/chat/assistedLogin", () => ({
  attemptAssistedLogin: async (opts: { pageUrl: string }) =>
    opts.pageUrl.includes("mercadolivre")
      ? { status: "manual_only", pageUrl: opts.pageUrl, detail: "login manual" }
      : { status: "ask_card", pageUrl: opts.pageUrl, detail: "card seguro" },
}));

vi.mock("@/lib/runtime/model/client", () => ({
  chatCompletion: async () => ({ content: "ok", toolProposal: null }),
}));

import { detectChatBrowserRequest } from "@/lib/chat/browserRequest";
import { runChatBuildFlow } from "@/lib/chat/buildRunner";
import { resolveHumanIntervention } from "@/lib/chat/computerFlow";
import { runComputerAgentStep } from "@/lib/chat/computerAgentTool";
import { FakeRunStore } from "../fakeRunStore";
import { foldPersistedRun, setRunStoreForTests } from "../runStore";

const MODEL = {
  provider: "gemini" as const,
  apiKey: "k",
  model: "m",
  baseUrl: "http://127.0.0.1:9",
};

let store: FakeRunStore;

beforeEach(() => {
  store = new FakeRunStore();
  setRunStoreForTests(store);
  h.navigatedUrls = [];
  h.emittedStates = [];
  h.currentUrl = null;
});

describe("R1 — Kiwify até login cria run + gate (leitura do card segue velha)", () => {
  it("detector → loop → gate login_password, sem query no log", async () => {
    const detected = detectChatBrowserRequest("abra a Kiwify e veja meus produtos");
    expect(detected?.url).toContain("kiwify.com.br");

    const flow = await runChatBuildFlow({
      userId: "user-1",
      conversationId: "conv-r1",
      userText: "abra a Kiwify e veja meus produtos",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: detected!.url,
    });
    if (!flow.executed) throw new Error("esperava fluxo executado");
    expect(flow.status).toBe("waiting_login");

    const run = await store.findActiveRunForConversation("conv-r1");
    expect(run).not.toBeNull();
    expect(run!.status).toBe("waiting_user");
    const gate = await store.getPendingGate(run!.id);
    expect(gate?.kind).toBe("login_password");
    expect(gate?.platform).toBe("dashboard.kiwify.com.br");
    expect(gate?.origin).toBe("https://dashboard.kiwify.com.br");

    const events = await store.listEvents(run!.id);
    expect(events.map((e) => e.type)).toEqual([
      "plan_updated",
      "tool_started",
      "tool_finished",
      "gate_opened",
    ]);
    expect(JSON.stringify(events)).not.toContain("next=/produtos");
    // Caminho velho intacto: waiting_human emitido para o card atual.
    expect(h.emittedStates.some((s) => s.state === "waiting_human")).toBe(true);

    const fold = await foldPersistedRun(store, run!.id);
    expect(fold.status).toBe(run!.status);
    expect(fold.lastSeq).toBe(run!.lastSeq);

    // Resolução pelo caminho velho fecha o gate persistido.
    await resolveHumanIntervention("conv-r1", "login feito");
    const after = await store.getRun(run!.id);
    expect(after!.status).toBe("running");
    expect(await store.getPendingGate(run!.id)).toBeNull();
    const types = (await store.listEvents(run!.id)).map((e) => e.type);
    expect(types[types.length - 1]).toBe("gate_resolved");
  });
});

describe("R2/R3 — pedido novo supersede gate ML e abre run Kiwify", () => {
  it("ML manual_login → pedido novo Kiwify: superseded visível, sem clique no ML", async () => {
    const detectedMl = detectChatBrowserRequest("abra o Mercado Livre e faça login");
    expect(detectedMl?.url).toContain("mercadolivre.com.br");
    const flowMl = await runChatBuildFlow({
      userId: "user-1",
      conversationId: "conv-r2",
      userText: "abra o Mercado Livre e faça login",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: detectedMl!.url,
      botId: null,
    });
    if (!flowMl.executed) throw new Error("esperava fluxo executado");
    expect(flowMl.status).toBe("waiting_login");
    const mlRun = await store.findActiveRunForConversation("conv-r2");
    expect(mlRun!.status).toBe("waiting_user");
    expect((await store.getPendingGate(mlRun!.id))?.kind).toBe("manual_login");

    // Pedido novo (frase exata R2): o classificador do harness resolve
    // o alvo (negação com escopo) — nada de targetUrl injetado à mão.
    const detectedKiwify = detectChatBrowserRequest(
      "não abra o Mercado Livre, abra a Kiwify e veja produtos"
    );
    expect(detectedKiwify?.url).toContain("kiwify");
    h.navigatedUrls = [];
    const flowKiwify = await runChatBuildFlow({
      userId: "user-1",
      conversationId: "conv-r2",
      userText: "não abra o Mercado Livre, abra a Kiwify e veja produtos",
      history: [],
      modelConfig: MODEL,
      mode: "browser",
      targetUrl: detectedKiwify!.url,
      botId: null,
    });
    if (!flowKiwify.executed) throw new Error("esperava fluxo executado");
    expect(flowKiwify.status).toBe("waiting_login");
    // Nenhuma navegação de volta ao ML.
    expect(h.navigatedUrls.every((u) => !u.includes("mercadolivre"))).toBe(true);

    const oldRun = await store.getRun(mlRun!.id);
    expect(oldRun!.status).toBe("superseded");
    expect(await store.getPendingGate(mlRun!.id)).toBeNull();

    const newRun = await store.findActiveRunForConversation("conv-r2");
    expect(newRun!.id).not.toBe(mlRun!.id);
    expect(newRun!.supersedesRunId).toBe(mlRun!.id);
    expect(newRun!.objective).toContain("Kiwify");
    expect((await store.getPendingGate(newRun!.id))?.kind).toBe("login_password");
    const fold = await foldPersistedRun(store, newRun!.id);
    expect(fold.status).toBe(newRun!.status);
  });
});

describe("falha fechada no passo", () => {
  it("sem registrar o run, nenhuma ação executa no navegador", async () => {
    store.failNextWrite = new Error('relation "runs" does not exist');
    const result = await runComputerAgentStep({
      userId: "user-1",
      conversationId: "conv-falha",
      input: JSON.stringify({
        kind: "navigate",
        url: "https://kiwify.com.br/",
        objective: "ver produtos",
        explicitNewRequest: true,
      }),
    });
    if (result.ok) throw new Error("esperava falha fechada");
    expect(result.error).toBe("RUN_STATE_UNAVAILABLE");
    expect(h.navigatedUrls).toEqual([]);
  });
});
