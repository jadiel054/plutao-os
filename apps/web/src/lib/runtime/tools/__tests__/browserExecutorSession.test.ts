import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Modo sessão do executor (M2, caminho gratuito): o `storageState` é
 * restaurado do Neon e persistido ao fim — com o Playwright todo mockado
 * (o e2e com Chromium real vive em browserExecutor.test.ts, com opt-in).
 */

const { fakeContext, fakeBrowser, fakeChromium } = vi.hoisted(() => {
  const fakePage = {
    goto: vi.fn().mockResolvedValue(undefined),
    title: vi.fn().mockResolvedValue("Example Domain"),
    url: vi.fn().mockReturnValue("https://example.com"),
    waitForLoadState: vi.fn().mockResolvedValue(undefined),
    locator: vi.fn(() => ({
      first: () => ({
        waitFor: vi.fn().mockResolvedValue(undefined),
        textContent: vi.fn().mockResolvedValue("R$ 10"),
        getAttribute: vi.fn().mockResolvedValue(null),
      }),
    })),
    screenshot: vi.fn().mockResolvedValue(Buffer.from("png-bytes")),
    waitForTimeout: vi.fn().mockResolvedValue(undefined),
  };
  const fakeContext = {
    pages: vi.fn().mockReturnValue([]),
    newPage: vi.fn().mockResolvedValue(fakePage),
    storageState: vi
      .fn()
      .mockResolvedValue({ cookies: [{ name: "s", value: "v", domain: "d", path: "/" }], origins: [] }),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const fakeBrowser = {
    newContext: vi.fn().mockResolvedValue(fakeContext),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const fakeChromium = {
    launch: vi.fn().mockResolvedValue(fakeBrowser),
    launchPersistentContext: vi.fn().mockResolvedValue(fakeContext),
  };
  return { fakePage, fakeContext, fakeBrowser, fakeChromium };
});

vi.mock("playwright-core", () => ({ chromium: fakeChromium }));

vi.mock("@/lib/computer/browserSessionState", () => ({
  BrowserSessionStateError: class BrowserSessionStateError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = "BrowserSessionStateError";
      this.code = code;
    }
  },
  loadBrowserSessionState: vi.fn(),
  saveBrowserSessionState: vi.fn(),
}));

import {
  BrowserSessionStateError,
  loadBrowserSessionState,
  saveBrowserSessionState,
} from "@/lib/computer/browserSessionState";
import { executeBrowserSteps, HUMAN_LIKE_CONTEXT_OPTIONS } from "../browserExecutor";

const SAVED_STATE = {
  cookies: [{ name: "session", value: "abc", domain: ".shopee.com.br", path: "/" }],
  origins: [{ origin: "https://shopee.com.br", localStorage: [] }],
};

const NAVIGATE = { type: "navigate" as const, url: "https://example.com" };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PLUTAO_BROWSER_LOCAL = "true";
  vi.mocked(loadBrowserSessionState).mockResolvedValue(SAVED_STATE as never);
  vi.mocked(saveBrowserSessionState).mockResolvedValue(undefined);
});

describe("executeBrowserSteps — modo sessão (M2)", () => {
  it("restaura o estado salvo e persiste o estado ao fim", async () => {
    const result = await executeBrowserSteps([NAVIGATE], { session: { scope: "store" } });
    expect(result.ok).toBe(true);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].ok).toBe(true);
    expect(result.results[0].url).toBe("https://example.com");
    expect(loadBrowserSessionState).toHaveBeenCalledWith("store");
    expect(fakeChromium.launch).toHaveBeenCalledTimes(1);
    expect(fakeChromium.launchPersistentContext).not.toHaveBeenCalled();
    expect(fakeBrowser.newContext).toHaveBeenCalledWith({
      ...HUMAN_LIKE_CONTEXT_OPTIONS,
      storageState: SAVED_STATE,
    });
    expect(saveBrowserSessionState).toHaveBeenCalledWith(
      "store",
      expect.objectContaining({ cookies: expect.any(Array) })
    );
    expect(result.sessionState).toEqual({ restored: true, persisted: true });
    expect(fakeBrowser.close).toHaveBeenCalled();
    expect(fakeContext.close).toHaveBeenCalled();
  });

  it("sem estado salvo, usa contexto fresco e persiste ao fim", async () => {
    vi.mocked(loadBrowserSessionState).mockResolvedValue(null);
    const result = await executeBrowserSteps([NAVIGATE], { session: { scope: "store" } });
    expect(result.ok).toBe(true);
    expect(fakeBrowser.newContext).toHaveBeenCalledWith({ ...HUMAN_LIKE_CONTEXT_OPTIONS });
    expect(result.sessionState).toEqual({ restored: false, persisted: true });
  });

  it("falha de carga (CORRUPT) não derruba a execução: segue fresco e registra", async () => {
    vi.mocked(loadBrowserSessionState).mockRejectedValue(
      new BrowserSessionStateError("BROWSER_STATE_CORRUPT", "ilegível")
    );
    const result = await executeBrowserSteps([NAVIGATE], { session: { scope: "store" } });
    expect(result.ok).toBe(true);
    expect(fakeBrowser.newContext).toHaveBeenCalledWith({ ...HUMAN_LIKE_CONTEXT_OPTIONS });
    expect(result.sessionState).toEqual({
      restored: false,
      persisted: true,
      loadError: "BROWSER_STATE_CORRUPT",
    });
  });

  it("falha de persistência (sem chave) não invalida a coleta: registra", async () => {
    vi.mocked(saveBrowserSessionState).mockRejectedValue(
      new BrowserSessionStateError("BROWSER_STATE_ENCRYPTION_UNAVAILABLE", "sem chave")
    );
    const result = await executeBrowserSteps([NAVIGATE], { session: { scope: "store" } });
    expect(result.ok).toBe(true);
    expect(result.sessionState).toEqual({
      restored: true,
      persisted: false,
      persistError: "BROWSER_STATE_ENCRYPTION_UNAVAILABLE",
    });
  });

  it("sem session, o comportamento legado (perfil em disco) não muda", async () => {
    const result = await executeBrowserSteps([NAVIGATE]);
    expect(result.ok).toBe(true);
    expect(fakeChromium.launchPersistentContext).toHaveBeenCalledTimes(1);
    expect(fakeChromium.launch).not.toHaveBeenCalled();
    expect(loadBrowserSessionState).not.toHaveBeenCalled();
    expect(saveBrowserSessionState).not.toHaveBeenCalled();
    expect(result.sessionState).toBeUndefined();
  });

  it("URL bloqueada não sobe o navegador nem toca o estado", async () => {
    const result = await executeBrowserSteps(
      [{ type: "navigate", url: "http://127.0.0.1/admin" }],
      { session: { scope: "store" } }
    );
    expect(result.ok).toBe(false);
    expect(fakeChromium.launch).not.toHaveBeenCalled();
    expect(loadBrowserSessionState).not.toHaveBeenCalled();
    expect(result.sessionState).toBeUndefined();
  });
});
