/**
 * TOOL "computer" — Nix opera o navegador remoto (Parte 2).
 *
 * Provas: parser com guard SSRF na borda; pausa com HUMANO no controle;
 * CONTROL_UNCONFIRMED quando o estado durável não é confirmável (nenhum
 * comando CDP); ACTION_OK gravando checkpoint; tela de login SEM credencial
 * autorizada → intervenção humana (WAITING_HUMAN_LOGIN) — nunca senha no chat.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  return {
    isHumanInControl: vi.fn(),
    durableControllerState: vi.fn(),
    ensureSession: vi.fn(),
    attachForAction: vi.fn(async () => null),
    reserve: vi.fn(),
    durableViewForBot: vi.fn(),
    conversationBotRows: [] as Array<{ botId: string | null }>,
    agentToolRows: [{ tools: [] as string[] }] as Array<{ tools: unknown }>,
    executeAction: vi.fn(),
    getLatestCheckpoint: vi.fn(),
    saveComputerCheckpoint: vi.fn(),
    requestHumanIntervention: vi.fn(),
    getPendingLoginIntervention: vi.fn(),
    supersedePendingLoginIntervention: vi.fn(),
  };
});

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

// Bot da conversa (conversations.botId) e allowlist do computador
// (agents.tools, PR-6): o shape do select distingue as duas leituras.
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: (shape: Record<string, unknown>) => ({
      from: () => ({
        where: () => ({
          limit: async () =>
            "tools" in shape ? h.agentToolRows : h.conversationBotRows,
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

import {
  deterministicComputerStepId,
  parseAgentComputerInput,
  registrableDomain,
  runComputerAgentStep,
} from "../computerAgentTool";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { appendRunEvent, setRunStoreForTests } from "@/lib/runs/runStore";
import { ensureRunForStep, recordGateOpened } from "@/lib/runs/runRecorder";
import { claimRunOwnership, getRunOwner } from "@/lib/runs/runOwner";

let runStore: FakeRunStore;

/** Run+gate reais no fake: o bloqueio por identidade grava NESSE run. */
async function seedPendingGate(input: {
  gateKind: "login_password" | "manual_login";
  pageUrl: string;
  objective: string;
}) {
  const run = await ensureRunForStep({
    userId: "user-1",
    botId: null,
    conversationId: "conv-1",
    objective: input.objective,
    explicitNewRequest: true,
    store: runStore,
  });
  await recordGateOpened({
    conversationId: "conv-1",
    userId: "user-1",
    botId: null,
    objective: input.objective,
    gateKind: input.gateKind,
    pageUrl: input.pageUrl,
    reason: "login pendente",
    run,
    store: runStore,
  });
  const gate = await runStore.getPendingGate(run.id);
  if (!gate) throw new Error("gate não abriu no setup");
  return { run, gate };
}
import type { ComputerSession } from "@/lib/computer/provider";

function fakeSession(status = "ready"): ComputerSession {
  return {
    id: "s-1",
    provider: "browserless",
    snapshot: () => ({
      sessionId: "s-1",
      provider: "browserless",
      status: status as "ready",
      controller: "agent",
      createdAt: 0,
      leaseExpiresAt: 110_000,
      lastSeenAt: 0,
      unitsUsed: 0,
      error: null,
    }),
    connectionInfo: (screenEndpoint, inputEndpoint) => ({
      sessionId: "s-1",
      provider: "browserless",
      status: status as "ready",
      controller: "agent",
      screenTransport: "sse-screencast-proxy" as const,
      screenEndpoint,
      inputEndpoint,
    }),
    compareAndSetController: () => false,
    executeAction: h.executeAction,
    subscribeScreen: () => () => undefined,
    getLastFrame: () => null,
    reconnect: async () => undefined,
    close: async () => undefined,
  } as ComputerSession;
}

const BASE = { userId: "user-1", conversationId: "conv-1" };

beforeEach(() => {
  // Fatia A: recorder do loop sobre fake fiel (sem banco).
  runStore = new FakeRunStore();
  setRunStoreForTests(runStore);
  h.isHumanInControl.mockResolvedValue(false);
  h.durableControllerState.mockResolvedValue("agent");
  h.getLatestCheckpoint.mockResolvedValue(null);
  h.saveComputerCheckpoint.mockResolvedValue(undefined);
  h.requestHumanIntervention.mockResolvedValue(undefined);
  h.getPendingLoginIntervention.mockReset();
  h.getPendingLoginIntervention.mockResolvedValue(null);
  h.supersedePendingLoginIntervention.mockReset();
  h.supersedePendingLoginIntervention.mockResolvedValue(undefined);
  h.executeAction.mockReset();
  h.ensureSession.mockReset();
  h.reserve.mockReset();
  h.attachForAction.mockReset();
  h.attachForAction.mockResolvedValue(null);
  h.durableViewForBot.mockReset();
  h.durableViewForBot.mockResolvedValue({
    sessionId: null,
    conversationId: null,
    status: "offline",
    controller: "agent",
  });
  h.conversationBotRows = [];
  // Legado sem marcador: computador ligado (cenários que já passavam).
  h.agentToolRows = [{ tools: [] }];
});

describe("parseAgentComputerInput — guard de URLs na borda (SSRF)", () => {
  it("navigate público ok e carrega objective/currentStep/nextAction", () => {
    const parsed = parseAgentComputerInput(
      JSON.stringify({ kind: "navigate", url: "https://portal.test/login", objective: "comprar", currentStep: "abrir site", nextAction: "procurar preço" })
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.action).toMatchObject({ kind: "navigate", url: "https://portal.test/login" });
    expect(parsed?.objective).toBe("comprar");
    expect(parsed?.nextAction).toBe("procurar preço");
  });

  it("URLs internas/privadas/metadata são REJEITADAS:", () => {
    for (const url of [
      "http://localhost:3000/admin",
      "http://127.0.0.1/x",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1/x",
      "file:///etc/passwd",
    ]) {
      expect(parseAgentComputerInput(JSON.stringify({ kind: "navigate", url }))).toBeNull();
    }
  });

  it("JSON inválido, dados faltando e text longo → null", () => {
    expect(parseAgentComputerInput("não é json")).toBeNull();
    expect(parseAgentComputerInput(JSON.stringify({ kind: "navigate" }))).toBeNull();
    expect(parseAgentComputerInput(JSON.stringify({ kind: "mouse" }))).toBeNull();
    expect(parseAgentComputerInput(JSON.stringify({ kind: "key", text: "x".repeat(65) }))).toBeNull();
    expect(parseAgentComputerInput(JSON.stringify({ kind: "desconhecido" }))).toBeNull();
  });
});

describe("runComputerAgentStep — pausa e fail-safe do controle", () => {
  it("sem conversa → NO_CONVERSATION", async () => {
    const result = await runComputerAgentStep({ ...BASE, conversationId: null, input: "{}" });
    expect(result).toMatchObject({ ok: false, tool: "computer", error: "NO_CONVERSATION" });
  });

  it("humano no controle → HUMAN_IN_CONTROL e NENHUM comando executado", async () => {
    h.isHumanInControl.mockResolvedValue(true);
    const result = await runComputerAgentStep({ ...BASE, input: JSON.stringify({ kind: "navigate", url: "https://portal.test" }) });
    expect(result).toMatchObject({ ok: false, error: "HUMAN_IN_CONTROL" });
    expect(h.ensureSession).not.toHaveBeenCalled();
    expect(h.executeAction).not.toHaveBeenCalled();
  });

  it("controller durável 'human' → HUMAN_IN_CONTROL (fonte durável prevalece)", async () => {
    h.durableControllerState.mockResolvedValue("human");
    const result = await runComputerAgentStep({ ...BASE, input: "{}" });
    expect(result).toMatchObject({ ok: false, error: "HUMAN_IN_CONTROL" });
    expect(h.executeAction).not.toHaveBeenCalled();
  });

  it("controller durável 'unknown' COM sessão garantida → CONTROL_UNCONFIRMED e NENHUM comando CDP", async () => {
    h.durableControllerState.mockResolvedValue("unknown");
    h.ensureSession.mockResolvedValue(fakeSession());
    const result = await runComputerAgentStep({ ...BASE, input: JSON.stringify({ kind: "navigate", url: "https://portal.test" }) });
    expect(result).toMatchObject({ ok: false, error: "CONTROL_UNCONFIRMED" });
    expect(h.executeAction).not.toHaveBeenCalled();
  });

  it("chat NOVO sem registro durável: reserva a sessão, confirma 'agent' e entrega o título real (reteste #306)", async () => {
    // Antes: gate antes da reserva → CONTROL_UNCONFIRMED para sempre.
    h.durableControllerState
      .mockResolvedValueOnce("unknown") // ainda não existe sessão
      .mockResolvedValue("agent"); // reserva nasceu com controller agent
    h.ensureSession.mockResolvedValue(null);
    h.reserve.mockResolvedValue({ ok: true, session: fakeSession() });
    h.executeAction.mockResolvedValue({
      pageUrl: "https://example.com/",
      pageTitle: "Example Domain",
      isLogin: false,
    });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://example.com", objective: "diga o título exato" }),
    });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.ok ? result.output : "")).toMatchObject({
      status: "ACTION_OK",
      pageTitle: "Example Domain",
    });
    expect(h.reserve).toHaveBeenCalledTimes(1);
    // Chat principal sem bot: reserva genérica (botId null), política intacta.
    expect(h.reserve).toHaveBeenCalledWith({
      conversationId: "conv-1",
      userId: "user-1",
      botId: null,
    });
    expect(h.durableViewForBot).not.toHaveBeenCalled();
    expect(h.executeAction).toHaveBeenCalledTimes(1);
  });

  it("inspect lê a página atual sem navegar e sem exigir URL (balão sem URL, reteste #306)", async () => {
    const session = fakeSession() as unknown as Record<string, unknown>;
    session.refreshPageInfo = async () => ({
      pageUrl: "https://example.com/",
      pageTitle: "Example Domain",
    });
    h.attachForAction.mockResolvedValue(session as never);
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "inspect", objective: "me diga o título exato desta página" }),
    });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.ok ? result.output : "")).toMatchObject({
      status: "ACTION_OK",
      pageUrl: "https://example.com/",
      pageTitle: "Example Domain",
    });
    // Nenhuma navegação: executeAction nem foi chamado.
    expect(h.executeAction).not.toHaveBeenCalled();
    expect(parseAgentComputerInput(JSON.stringify({ kind: "inspect" }))?.action).toEqual({
      kind: "inspect",
    });
  });

  it("cota esgotada → QUOTA_EXHAUSTED tipado, nunca SESSION_UNAVAILABLE genérico", async () => {
    h.ensureSession.mockResolvedValue(null);
    h.reserve.mockResolvedValue({ ok: false, reason: "QUOTA_EXHAUSTED" });
    const result = await runComputerAgentStep({ ...BASE, input: JSON.stringify({ kind: "navigate", url: "https://portal.test" }) });
    expect(result).toMatchObject({ ok: false, error: "QUOTA_EXHAUSTED" });
  });

  it("ação ok → ACTION_OK e checkpoint salvo com objetivo/próximo passo", async () => {
    h.ensureSession.mockResolvedValue(fakeSession());
    h.executeAction.mockResolvedValue({ pageUrl: "https://portal.test/", pageTitle: "Portal", isLogin: false });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://portal.test/", objective: "comprar licença", currentStep: "abrir site", nextAction: "procurar preço" }),
    });
    expect(result).toMatchObject({ ok: true });
    expect(JSON.parse(result.ok ? result.output : "")).toMatchObject({ status: "ACTION_OK", pageUrl: "https://portal.test/" });
    expect(h.saveComputerCheckpoint).toHaveBeenCalledTimes(1);
    const cp = h.saveComputerCheckpoint.mock.calls[0]![1] as Record<string, unknown>;
    expect(cp.objective).toBe("comprar licença");
    expect(cp.nextAction).toBe("procurar preço");
    expect(cp.pageUrl).toBe("https://portal.test/");
  });

  it("tela de login SEM credencial autorizada → WAITING_HUMAN_LOGIN + pedido de intervenção (nunca senha no chat)", async () => {
    h.ensureSession.mockResolvedValue(fakeSession());
    h.executeAction.mockResolvedValue({ pageUrl: "https://portal.test/login", pageTitle: "Sign in", isLogin: true });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://portal.test/login", currentStep: "chegou ao login" }),
    });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.ok ? result.output : "")).toMatchObject({
      status: "WAITING_HUMAN_LOGIN",
      pageUrl: "https://portal.test/login",
    });
    expect(h.executeAction).toHaveBeenCalledTimes(1);
    expect(h.requestHumanIntervention).toHaveBeenCalledTimes(1);
    const [, request] = h.requestHumanIntervention.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(String(request.reason)).toContain("login");
    expect(String(request.instruction)).toContain("NUNCA");
    expect((request.checkpoint as Record<string, unknown>).pageUrl).toBe("https://portal.test/login");
  });
});

describe("runComputerAgentStep — sessão do bot (PR1 Sala do Bot)", () => {
  it("conversa de bot SEM sessão viva reserva com bot_id (nunca genérica)", async () => {
    h.conversationBotRows = [{ botId: "bot-loja" }];
    h.ensureSession.mockResolvedValue(null);
    h.reserve.mockResolvedValue({ ok: true, session: fakeSession() });
    h.executeAction.mockResolvedValue({
      pageUrl: "https://kiwify.com.br/",
      pageTitle: "Kiwify",
      isLogin: false,
    });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://kiwify.com.br/", objective: "abrir a Kiwify" }),
    });
    expect(result.ok).toBe(true);
    expect(h.durableViewForBot).toHaveBeenCalledWith("user-1", "bot-loja");
    expect(h.reserve).toHaveBeenCalledTimes(1);
    expect(h.reserve).toHaveBeenCalledWith({
      conversationId: "conv-1",
      userId: "user-1",
      botId: "bot-loja",
    });
  });

  it("botId explícito do chamador vence o bot da conversa", async () => {
    h.conversationBotRows = [{ botId: "bot-da-conversa" }];
    h.ensureSession.mockResolvedValue(null);
    h.reserve.mockResolvedValue({ ok: true, session: fakeSession() });
    h.executeAction.mockResolvedValue({ pageUrl: "https://portal.test/", pageTitle: "Portal", isLogin: false });
    const result = await runComputerAgentStep({
      ...BASE,
      botId: "bot-explicito",
      input: JSON.stringify({ kind: "navigate", url: "https://portal.test/" }),
    });
    expect(result.ok).toBe(true);
    expect(h.reserve).toHaveBeenCalledWith({
      conversationId: "conv-1",
      userId: "user-1",
      botId: "bot-explicito",
    });
  });

  it("computador desligado no bot (computer:off) bloqueia sem executar nada (PR-6)", async () => {
    h.conversationBotRows = [{ botId: "bot-loja" }];
    h.agentToolRows = [{ tools: ["computer:off"] }];
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://kiwify.com.br/" }),
    });
    expect(result).toMatchObject({ ok: false, error: "COMPUTER_DISABLED_FOR_BOT" });
    expect(h.reserve).not.toHaveBeenCalled();
    expect(h.ensureSession).not.toHaveBeenCalled();
    expect(h.executeAction).not.toHaveBeenCalled();
  });

  it("sessão viva do bot em outra conversa: opera nela (conversationId da sessão)", async () => {
    h.conversationBotRows = [{ botId: "bot-loja" }];
    h.durableViewForBot.mockResolvedValue({
      sessionId: "s-sala",
      conversationId: "conv-sala",
      status: "ready",
      controller: "agent",
    });
    h.ensureSession.mockResolvedValue(null);
    h.attachForAction.mockResolvedValue(fakeSession() as never);
    h.executeAction.mockResolvedValue({
      pageUrl: "https://kiwify.com.br/",
      pageTitle: "Kiwify",
      isLogin: false,
    });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://kiwify.com.br/" }),
    });
    expect(result.ok).toBe(true);
    // Attach/ensure/gate durável leem a conversa DA SESSÃO, não a do chat.
    expect(h.ensureSession).toHaveBeenCalledWith("conv-sala", "user-1");
    expect(h.attachForAction).toHaveBeenCalledWith("conv-sala", "user-1");
    expect(h.durableControllerState).toHaveBeenCalledWith("conv-sala", "user-1");
    // Sessão viva reaproveitada: nenhuma reserva nova (nem genérica).
    expect(h.reserve).not.toHaveBeenCalled();
    // Checkpoint nas duas conversas: a atual e a da sessão.
    const checkpointConvs = h.saveComputerCheckpoint.mock.calls.map((c) => c[0]);
    expect(checkpointConvs).toContain("conv-1");
    expect(checkpointConvs).toContain("conv-sala");
  });
});

describe("gate de segurança — mouse/key do agente e parada dura", () => {
  it("mouse/key por coordenada não existem para o agente (bypass de senha fechado)", async () => {
    expect(parseAgentComputerInput(JSON.stringify({ kind: "mouse", type: "click", x: 10, y: 10 }))).toBeNull();
    expect(parseAgentComputerInput(JSON.stringify({ kind: "key", text: "Enter" }))).toBeNull();
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "key", text: "minha-senha" }),
    });
    expect(result).toMatchObject({ ok: false, error: "INVALID_INPUT" });
    expect(h.ensureSession).not.toHaveBeenCalled();
    expect(h.executeAction).not.toHaveBeenCalled();
  });

  it("intervenção de login pendente → WAITING_HUMAN_LOGIN sem executar nada", async () => {
    const seeded = await seedPendingGate({
      gateKind: "login_password",
      pageUrl: "https://kiwify.com.br/login",
      objective: "ver produtos na Kiwify",
    });
    h.getPendingLoginIntervention.mockResolvedValue({
      reason: "Parei numa tela de login",
      pageUrl: "https://kiwify.com.br/login",
      objective: "ver produtos na Kiwify",
      gateId: seeded.gate.id,
      runId: seeded.run.id,
      kind: "login_password",
    });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://kiwify.com.br/produtos" }),
    });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.ok ? result.output : "")).toMatchObject({
      status: "WAITING_HUMAN_LOGIN",
      pageUrl: "https://kiwify.com.br/login",
    });
    expect(h.ensureSession).not.toHaveBeenCalled();
    expect(h.reserve).not.toHaveBeenCalled();
    expect(h.executeAction).not.toHaveBeenCalled();
    expect(h.saveComputerCheckpoint).not.toHaveBeenCalled();
    expect(h.requestHumanIntervention).not.toHaveBeenCalled();
  });

  it("gate ML pendente + pedido novo explícito Kiwify supersede e executa (bateria 3)", async () => {
    const seeded = await seedPendingGate({
      gateKind: "manual_login",
      pageUrl: "https://www.mercadolivre.com.br/login",
      objective: "Abra o Mercado Livre",
    });
    h.getPendingLoginIntervention.mockResolvedValue({
      reason: "login manual",
      pageUrl: "https://www.mercadolivre.com.br",
      objective: "Abra o Mercado Livre",
      gateId: seeded.gate.id,
      runId: seeded.run.id,
      kind: "manual_login",
    });
    h.ensureSession.mockResolvedValue(fakeSession());
    h.executeAction.mockResolvedValue({
      ok: true,
      pageUrl: "https://kiwify.com.br/",
      pageTitle: "Kiwify",
      detail: "abriu",
    });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({
        kind: "navigate",
        url: "https://kiwify.com.br/",
        objective: "Abra a Kiwify e vá até produtos",
        explicitNewRequest: true,
      }),
    });
    expect(result.ok).toBe(true);
    expect(h.executeAction).toHaveBeenCalled();
    // Supersede por identidade: mira o run DO GATE (Fatia B).
    expect(h.supersedePendingLoginIntervention).toHaveBeenCalledWith(
      "conv-1",
      {
        objective: "Abra a Kiwify e vá até produtos",
        pageUrl: "https://kiwify.com.br/",
      },
      { runId: seeded.run.id }
    );
    const out = result.ok ? result.output : "";
    expect(out).not.toContain("WAITING_HUMAN_LOGIN");
    expect(out).not.toContain("Mercado Livre");
  });

  it("sem flag de pedido novo, navigate para outro site continua barrado pelo gate", async () => {
    const seeded = await seedPendingGate({
      gateKind: "manual_login",
      pageUrl: "https://www.mercadolivre.com.br/login",
      objective: "Abra o Mercado Livre",
    });
    h.getPendingLoginIntervention.mockResolvedValue({
      reason: "login manual",
      pageUrl: "https://www.mercadolivre.com.br",
      objective: "Abra o Mercado Livre",
      gateId: seeded.gate.id,
      runId: seeded.run.id,
      kind: "manual_login",
    });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://kiwify.com.br/" }),
    });
    expect(JSON.parse(result.ok ? result.output : "")).toMatchObject({
      status: "WAITING_HUMAN_LOGIN",
    });
    expect(h.executeAction).not.toHaveBeenCalled();
    expect(h.supersedePendingLoginIntervention).not.toHaveBeenCalled();
  });

  it("erro de leitura do gate → RUN_STATE_UNAVAILABLE, nada executa (falha fechada, Fatia B)", async () => {
    h.getPendingLoginIntervention.mockRejectedValue(new Error("conexão caiu"));
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://kiwify.com.br/" }),
    });
    expect(result).toMatchObject({ ok: false, error: "RUN_STATE_UNAVAILABLE" });
    expect(h.executeAction).not.toHaveBeenCalled();
    expect(h.ensureSession).not.toHaveBeenCalled();
  });

  it("registrableDomain junta subdomínios do mesmo site", () => {
    expect(registrableDomain("https://members.kiwify.com/login")).toBe("kiwify.com");
    expect(registrableDomain("https://dashboard.kiwify.com.br/")).toBe("kiwify.com.br");
    expect(registrableDomain("https://www.mercadolivre.com.br/login")).toBe("mercadolivre.com.br");
  });
});

describe("sessão cai/sem sessão — card só com sessão viva (Shopee 2026-12-28)", () => {
  function noSession() {
    h.ensureSession.mockResolvedValue(null);
    h.reserve.mockResolvedValue({ ok: false, reason: "SESSION_UNAVAILABLE" });
  }

  it("ML sem sessão após retries → SESSION_UNAVAILABLE, nenhum card/gate falso", async () => {
    noSession();
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({
        kind: "navigate",
        url: "https://www.mercadolivre.com.br/login",
        objective: "entrar no Mercado Livre e ver pedidos",
        explicitNewRequest: true,
      }),
    });
    expect(result).toMatchObject({ ok: false, error: "SESSION_UNAVAILABLE" });
    expect(h.requestHumanIntervention).not.toHaveBeenCalled();
    expect(h.executeAction).not.toHaveBeenCalled();
    // Reabertura tentada mais de uma vez antes de declarar caída.
    expect(h.ensureSession.mock.calls.length).toBeGreaterThan(1);
  });

  it("Shopee/Kiwify com intenção de login sem sessão → idem, sem card sem navegador", async () => {
    noSession();
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({
        kind: "navigate",
        url: "https://shopee.com.br/buyer/login",
        objective: "entrar na Shopee",
        explicitNewRequest: true,
      }),
    });
    expect(result).toMatchObject({ ok: false, error: "SESSION_UNAVAILABLE" });
    expect(h.requestHumanIntervention).not.toHaveBeenCalled();
    expect(h.executeAction).not.toHaveBeenCalled();
  });

  it("SESSION_LIMIT chega tipado, sem retentativas inúteis nem 'sessão caiu'", async () => {
    h.ensureSession.mockResolvedValue(null);
    h.reserve.mockResolvedValue({
      ok: false,
      reason: "SESSION_LIMIT",
      detail: "O computador está aberto em outra conversa sob o seu controle.",
    });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({
        kind: "navigate",
        url: "https://shopee.com.br/buyer/login",
        objective: "entrar na Shopee",
        explicitNewRequest: true,
      }),
    });
    expect(result).toMatchObject({ ok: false, error: "SESSION_LIMIT" });
    expect((result as { message?: string }).message).toContain("outra conversa");
    expect((result as { message?: string }).message).not.toContain("caiu");
    // Uma aquisição só: limite não muda em 800/1600ms.
    expect(h.reserve.mock.calls.length).toBe(1);
    expect(h.requestHumanIntervention).not.toHaveBeenCalled();
  });

  it("QUOTA_EXHAUSTED chega tipado com recuperação em pt-BR", async () => {
    h.ensureSession.mockResolvedValue(null);
    h.reserve.mockResolvedValue({ ok: false, reason: "QUOTA_EXHAUSTED" });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://example.com/", objective: "ler" }),
    });
    expect(result).toMatchObject({ ok: false, error: "QUOTA_EXHAUSTED" });
    expect((result as { message?: string }).message).toContain("cota gratuita");
    expect(h.reserve.mock.calls.length).toBe(1);
  });

  it("sem login conhecido sem sessão → SESSION_UNAVAILABLE honesta, nenhum gate inventado", async () => {
    noSession();
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({
        kind: "navigate",
        url: "https://pt.wikipedia.org/wiki/Plut%C3%A3o",
        objective: "ler o artigo sobre Plutão",
      }),
    });
    expect(result).toMatchObject({ ok: false, error: "SESSION_UNAVAILABLE" });
    expect(h.requestHumanIntervention).not.toHaveBeenCalled();
  });

  it("reason do login normal nomeia a plataforma, não dashboard.*.kiwify.*", async () => {
    h.ensureSession.mockResolvedValue(fakeSession());
    h.executeAction.mockResolvedValue({
      pageUrl: "https://dashboard.kiwify.com.br/login",
      pageTitle: "Entrar",
      isLogin: true,
    });
    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({
        kind: "navigate",
        url: "https://dashboard.kiwify.com.br/login",
        objective: "entrar na Kiwify",
      }),
    });
    expect(result.ok).toBe(true);
    const [, request] = h.requestHumanIntervention.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(String(request.reason)).toContain("da Kiwify");
    expect(String(request.reason)).not.toContain("dashboard");
  });
});

describe("passo idempotente (PR-2 F9)", () => {
  const NAV = JSON.stringify({
    kind: "navigate",
    url: "https://portal.test/produtos",
    objective: "ver produtos",
  });

  function navOk() {
    h.ensureSession.mockResolvedValue(fakeSession());
    h.executeAction.mockResolvedValue({
      pageUrl: "https://portal.test/produtos",
      pageTitle: "Produtos",
      isLogin: false,
    });
  }

  async function stepEvents() {
    const run = await runStore.findActiveRunForConversation("conv-1");
    if (!run) throw new Error("run não nasceu");
    const events = await runStore.listEvents(run.id);
    return {
      run,
      started: events.filter((e) => e.type === "tool_started"),
      finished: events.filter((e) => e.type === "tool_finished"),
    };
  }

  it("stepSeq duplicado depois do finished → resultado registrado, ação NÃO executa 2x", async () => {
    navOk();
    const first = await runComputerAgentStep({ ...BASE, input: NAV, stepSeq: 3 });
    const second = await runComputerAgentStep({ ...BASE, input: NAV, stepSeq: 3 });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(JSON.parse(second.ok ? second.output : "")).toMatchObject({
      status: "ACTION_OK",
      pageUrl: "https://portal.test/produtos",
      pageTitle: "Produtos",
      duplicate: true,
    });
    expect(h.executeAction).toHaveBeenCalledTimes(1);
    const { started, finished } = await stepEvents();
    expect(started).toHaveLength(1);
    expect(finished).toHaveLength(1);
    // stepId determinístico da identidade, gravado como correlation.
    expect(started[0]!.correlationId).toBe(
      deterministicComputerStepId({
        runId: started[0]!.runId,
        epoch: started[0]!.epoch,
        tool: "computer",
        action: { kind: "navigate", url: "https://portal.test/produtos" },
        occurrence: "seq:3",
      })
    );
  });

  it("repetido legítimo com stepSeq novo executa de novo (args idênticos)", async () => {
    navOk();
    const first = await runComputerAgentStep({ ...BASE, input: NAV, stepSeq: 3 });
    const second = await runComputerAgentStep({ ...BASE, input: NAV, stepSeq: 4 });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(JSON.parse(second.ok ? second.output : "")).not.toMatchObject({ duplicate: true });
    expect(h.executeAction).toHaveBeenCalledTimes(2);
    const { started, finished } = await stepEvents();
    expect(started).toHaveLength(2);
    expect(finished).toHaveLength(2);
    expect(started[0]!.correlationId).not.toBe(started[1]!.correlationId);
  });

  it("sem stepSeq: repetido legítimo em sequência executa (occurrence sobe pelo finished)", async () => {
    navOk();
    const first = await runComputerAgentStep({ ...BASE, input: NAV });
    const second = await runComputerAgentStep({ ...BASE, input: NAV });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(h.executeAction).toHaveBeenCalledTimes(2);
    const { started } = await stepEvents();
    expect(started.map((e) => e.payload.stepOccurrence)).toEqual(["occ:0", "occ:1"]);
  });

  it("sem stepSeq: duplicado concorrente em voo → STEP_IN_FLIGHT, clique/ação uma vez só", async () => {
    h.ensureSession.mockResolvedValue(fakeSession());
    let release!: (value: unknown) => void;
    h.executeAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const firstPromise = runComputerAgentStep({ ...BASE, input: NAV });
    // Espera o primeiro passo estar em voo (tool_started gravado e
    // ação pendurada) antes de disparar o duplicado.
    await vi.waitFor(() => expect(h.executeAction).toHaveBeenCalledTimes(1));
    const second = await runComputerAgentStep({ ...BASE, input: NAV });
    expect(second).toMatchObject({ ok: false, error: "STEP_IN_FLIGHT" });
    release({
      pageUrl: "https://portal.test/produtos",
      pageTitle: "Produtos",
      isLogin: false,
    });
    const first = await firstPromise;
    expect(first.ok).toBe(true);
    expect(h.executeAction).toHaveBeenCalledTimes(1);
    const { started, finished } = await stepEvents();
    expect(started).toHaveLength(1);
    expect(finished).toHaveLength(1);
  });

  it("tool_started existente sem finished (pré-semeado) → STEP_IN_FLIGHT, nada executa", async () => {
    navOk();
    const run = await ensureRunForStep({
      userId: "user-1",
      botId: null,
      conversationId: "conv-1",
      objective: "ver produtos",
      explicitNewRequest: true,
      store: runStore,
    });
    const stepId = deterministicComputerStepId({
      runId: run.id,
      epoch: run.epoch,
      tool: "computer",
      action: { kind: "navigate", url: "https://portal.test/produtos" },
      occurrence: "seq:7",
    });
    await appendRunEvent(runStore, {
      runId: run.id,
      epoch: run.epoch,
      type: "tool_started",
      actor: "tool",
      correlationId: stepId,
      idempotencyKey: `${stepId}:tool_started`,
      payload: { tool: "computer", actionKind: "navigate" },
    });
    const result = await runComputerAgentStep({ ...BASE, input: NAV, stepSeq: 7 });
    expect(result).toMatchObject({ ok: false, error: "STEP_IN_FLIGHT" });
    expect(h.executeAction).not.toHaveBeenCalled();
  });

  it("tool_finished com output no payload → duplicado devolve o output registrado", async () => {
    navOk();
    const run = await ensureRunForStep({
      userId: "user-1",
      botId: null,
      conversationId: "conv-1",
      objective: "ver produtos",
      explicitNewRequest: true,
      store: runStore,
    });
    const stepId = deterministicComputerStepId({
      runId: run.id,
      epoch: run.epoch,
      tool: "computer",
      action: { kind: "navigate", url: "https://portal.test/produtos" },
      occurrence: "seq:9",
    });
    await appendRunEvent(runStore, {
      runId: run.id,
      epoch: run.epoch,
      type: "tool_started",
      actor: "tool",
      correlationId: stepId,
      idempotencyKey: `${stepId}:tool_started`,
      payload: { tool: "computer", actionKind: "navigate" },
    });
    await appendRunEvent(runStore, {
      runId: run.id,
      epoch: run.epoch,
      type: "tool_finished",
      actor: "tool",
      correlationId: stepId,
      idempotencyKey: `${stepId}:tool_finished`,
      payload: {
        tool: "computer",
        actionKind: "navigate",
        ok: true,
        status: "ACTION_OK",
        output: JSON.stringify({ status: "ACTION_OK", pageTitle: "Registrado" }),
      },
    });
    const result = await runComputerAgentStep({ ...BASE, input: NAV, stepSeq: 9 });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.ok ? result.output : "")).toMatchObject({
      status: "ACTION_OK",
      pageTitle: "Registrado",
      duplicate: true,
    });
    expect(h.executeAction).not.toHaveBeenCalled();
  });

  it("dono de outro worker com lease vigente → RUN_OWNED_BY_OTHER, nada executa nem registra passo", async () => {
    navOk();
    const run = await ensureRunForStep({
      userId: "user-1",
      botId: null,
      conversationId: "conv-1",
      objective: "ver produtos",
      explicitNewRequest: true,
      store: runStore,
    });
    await claimRunOwnership(runStore, run.id, "worker-outro-processo", new Date());
    const result = await runComputerAgentStep({ ...BASE, input: NAV, stepSeq: 1 });
    expect(result).toMatchObject({ ok: false, error: "RUN_OWNED_BY_OTHER" });
    expect(h.executeAction).not.toHaveBeenCalled();
    const events = await runStore.listEvents(run.id);
    expect(events.filter((e) => e.type === "tool_started")).toHaveLength(0);
    // Dono continua sendo o outro worker (claim não roubou o lease).
    expect(getRunOwner((await runStore.getRun(run.id))!)?.workerId).toBe(
      "worker-outro-processo"
    );
  });

  it("passo vencedor grava o dono do processo no run", async () => {
    navOk();
    const result = await runComputerAgentStep({ ...BASE, input: NAV, stepSeq: 1 });
    expect(result.ok).toBe(true);
    const { run } = await stepEvents();
    expect(getRunOwner(run)?.workerId).toMatch(/^worker:\d+:/);
  });
});
