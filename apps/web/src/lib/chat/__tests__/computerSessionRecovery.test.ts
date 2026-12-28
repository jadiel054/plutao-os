/**
 * FATIA E — sessão do navegador que cai NO MEIO da ação (caso
 * Wikipedia): SESSION_NOT_FOUND/SESSION_UNAVAILABLE do provedor.
 * navigate/inspect/read reabrem a sessão e repetem UMA vez (com
 * controle durável reconfirmado — #338); click/type não repetem
 * (efeito pode já ter acontecido), reabrem para o próximo passo e
 * falham nomeados. Falha também na repetição sai nomeada, nunca crua.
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

import {
  canRetryAfterSessionLoss,
  isSessionLostError,
  runComputerAgentStep,
} from "../computerAgentTool";
import { ComputerProviderError, type ComputerSession } from "@/lib/computer/provider";
import { FakeRunStore } from "@/lib/runs/fakeRunStore";
import { setRunStoreForTests } from "@/lib/runs/runStore";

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
  setRunStoreForTests(new FakeRunStore());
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

describe("detecção e política de repetição", () => {
  it("isSessionLostError reconhece código tipado e mensagem achatada", () => {
    expect(
      isSessionLostError(new ComputerProviderError("SESSION_NOT_FOUND", "caiu"))
    ).toBe(true);
    expect(isSessionLostError(new Error("SESSION_UNAVAILABLE"))).toBe(true);
    expect(isSessionLostError({ code: "SESSION_NOT_FOUND" })).toBe(true);
    expect(isSessionLostError(new Error("elemento não encontrado"))).toBe(false);
    expect(
      isSessionLostError(new ComputerProviderError("QUOTA_EXHAUSTED", "cota"))
    ).toBe(false);
  });

  it("só navigate/inspect/read repetem sozinhos", () => {
    expect(canRetryAfterSessionLoss("navigate")).toBe(true);
    expect(canRetryAfterSessionLoss("inspect")).toBe(true);
    expect(canRetryAfterSessionLoss("read")).toBe(true);
    expect(canRetryAfterSessionLoss("click")).toBe(false);
    expect(canRetryAfterSessionLoss("type")).toBe(false);
    expect(canRetryAfterSessionLoss("scroll")).toBe(false);
  });
});

describe("runComputerAgentStep — recuperação de sessão caída", () => {
  it("navigate com SESSION_NOT_FOUND reabre a sessão e repete uma vez (Wikipedia)", async () => {
    const dead = fakeSession("s-dead", {
      executeAction: vi.fn(async () => {
        throw new ComputerProviderError(
          "SESSION_NOT_FOUND",
          "Sessão de navegador não está ativa."
        );
      }),
    });
    const fresh = fakeSession("s-fresh");
    h.ensureSession.mockResolvedValueOnce(dead).mockResolvedValueOnce(fresh);

    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({
        kind: "navigate",
        url: "https://pt.wikipedia.org/wiki/Plut%C3%A3o",
        objective: "abrir a Wikipedia e ler o título",
      }),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      const output = JSON.parse(result.output) as { status: string; pageTitle?: string };
      expect(output.status).toBe("ACTION_OK");
      expect(output.pageTitle).toBe("Plutão – Wikipédia");
    }
    expect(dead.executeAction).toHaveBeenCalledTimes(1);
    expect(fresh.executeAction).toHaveBeenCalledTimes(1);
    // Controle durável reconfirmado antes de repetir (#338).
    expect(h.durableControllerState.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("navigate que cai também na repetição falha nomeado, sem código cru", async () => {
    const dead = () =>
      fakeSession("s-dead", {
        executeAction: vi.fn(async () => {
          throw new ComputerProviderError("SESSION_NOT_FOUND", "caiu");
        }),
      });
    h.ensureSession.mockResolvedValueOnce(dead()).mockResolvedValueOnce(dead());

    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://pt.wikipedia.org" }),
    });
    expect(result).toMatchObject({ ok: false, error: "SESSION_UNAVAILABLE" });
    if (!result.ok) {
      expect(result.message).not.toMatch(/SESSION_NOT_FOUND/);
      expect(result.message).toMatch(/sessão do navegador caiu/i);
    }
  });

  it("click com sessão caída NÃO repete: reabre para o próximo passo e falha nomeado", async () => {
    const clickElement = vi.fn(async () => ({
      clicked: false,
      error: "SESSION_NOT_FOUND: sessão encerrada",
    }));
    const dead = fakeSession("s-dead", { clickElement });
    const freshClick = vi.fn(async () => ({ clicked: true, label: "Entrar" }));
    const fresh = fakeSession("s-fresh", { clickElement: freshClick });
    // click prefere attach; sem attach, ensure. Recuperação idem.
    h.ensureSession.mockResolvedValueOnce(dead).mockResolvedValueOnce(fresh);

    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "click", label: "Entrar", objective: "abrir o site" }),
    });

    expect(result).toMatchObject({ ok: false, error: "SESSION_UNAVAILABLE" });
    if (!result.ok) expect(result.message).toMatch(/não repeti o clique/i);
    expect(clickElement).toHaveBeenCalledTimes(1);
    expect(freshClick).not.toHaveBeenCalled();
    expect(h.ensureSession.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("humano assume durante a recuperação: nada repete (#338)", async () => {
    const dead = fakeSession("s-dead", {
      executeAction: vi.fn(async () => {
        throw new ComputerProviderError("SESSION_NOT_FOUND", "caiu");
      }),
    });
    const fresh = fakeSession("s-fresh");
    h.ensureSession.mockResolvedValueOnce(dead).mockResolvedValueOnce(fresh);
    // "agent" nas checagens anteriores à ação; "human" na reconfirmação
    // pós-recuperação.
    h.durableControllerState
      .mockResolvedValueOnce("agent")
      .mockResolvedValueOnce("agent")
      .mockResolvedValueOnce("human");

    const result = await runComputerAgentStep({
      ...BASE,
      input: JSON.stringify({ kind: "navigate", url: "https://pt.wikipedia.org" }),
    });
    expect(result).toMatchObject({ ok: false, error: "SESSION_UNAVAILABLE" });
    if (!result.ok) expect(result.message).toMatch(/você está no controle/i);
    expect(fresh.executeAction).not.toHaveBeenCalled();
  });
});

describe("intersticial Shopee — pós-condição e modal tardio (pós-#379)", () => {
  const LOGIN_URL = "https://shopee.com.br/buyer/login";
  const div = (index: number, label: string) => ({
    index, tag: "div", role: "div", label, labelSource: "text" as const,
  });
  const loginEls = [
    { index: 90, tag: "input", role: "input", label: "Email", inputType: "email", labelSource: "text" as const },
    { index: 91, tag: "input", role: "input", label: "Senha", inputType: "password", labelSource: "text" as const },
  ];
  const withLanguage = {
    url: LOGIN_URL, title: "Entrar | Shopee",
    text: "Selecione seu idioma Português (BR) English Entrar",
    elements: [div(0, "Português (BR)"), div(1, "English"), ...loginEls],
  };
  const cleanLogin = {
    url: LOGIN_URL, title: "Entrar | Shopee", text: "Entrar", elements: loginEls,
  };

  function shopeeSession(snapshots: Array<typeof withLanguage | typeof cleanLogin>) {
    let reads = 0;
    const clickElement = vi.fn(async (target: { label?: string }) => ({
      clicked: true, label: target.label, via: "mouse" as const,
    }));
    const session = fakeSession("s-shopee", {
      executeAction: vi.fn(async () => ({
        pageUrl: LOGIN_URL, pageTitle: "Entrar | Shopee", isLogin: true,
      })),
      readPage: vi.fn(async () => snapshots[Math.min(reads++, snapshots.length - 1)]!),
      clickElement,
    });
    h.ensureSession.mockResolvedValue(session);
    return { clickElement };
  }
  const input = JSON.stringify({
    kind: "navigate", url: LOGIN_URL,
    objective: "abrir a Shopee e entrar na minha conta",
  });

  it("idioma dispensado com evidência → card limpo, sem atenção de overlay", async () => {
    const { clickElement } = shopeeSession([withLanguage, cleanLogin]);
    const result = await runComputerAgentStep({ ...BASE, input });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const output = JSON.parse(result.output) as { status: string; detail: string };
      expect(output.status).toBe("WAITING_HUMAN_LOGIN");
      expect(output.detail).not.toContain("Overlay não dispensado");
    }
    expect(clickElement).toHaveBeenCalledWith({ label: "Português (BR)" });
    const [, request] = h.requestHumanIntervention.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(String(request.reason)).not.toContain("continua sobre a tela");
  });

  it("clique sem efeito retenta uma vez e NOMEIA a falha no card", async () => {
    const { clickElement } = shopeeSession([withLanguage]);
    const result = await runComputerAgentStep({ ...BASE, input });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const output = JSON.parse(result.output) as { status: string; detail: string };
      expect(output.status).toBe("WAITING_HUMAN_LOGIN");
      expect(output.detail).toContain("Overlay não dispensado");
      expect(output.detail).toContain("seletor de idioma continua sobre a tela");
    }
    expect(clickElement).toHaveBeenCalledTimes(2);
    const [, request] = h.requestHumanIntervention.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(String(request.reason)).toContain("continua sobre a tela");
  });

  it("modal tardio é pego na re-checagem antes do card", async () => {
    const { clickElement } = shopeeSession([cleanLogin, withLanguage, cleanLogin]);
    const result = await runComputerAgentStep({ ...BASE, input });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const output = JSON.parse(result.output) as { detail: string };
      expect(output.detail).not.toContain("Overlay não dispensado");
    }
    expect(clickElement).toHaveBeenCalledWith({ label: "Português (BR)" });
  });

  it("overlay no texto sem clique coletado nomeia em vez de afirmar dispensa", async () => {
    const noClick = { ...cleanLogin, text: "Selecione seu idioma Entrar" };
    const { clickElement } = shopeeSession([noClick]);
    const result = await runComputerAgentStep({ ...BASE, input });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const output = JSON.parse(result.output) as { detail: string };
      expect(output.detail).toContain("nenhum clique coletado o dispensa");
    }
    expect(clickElement).not.toHaveBeenCalled();
  });

  it("formulário limpo não clica nada", async () => {
    const { clickElement } = shopeeSession([cleanLogin]);
    const result = await runComputerAgentStep({ ...BASE, input });
    expect(result.ok).toBe(true);
    expect(clickElement).not.toHaveBeenCalled();
  });
});
