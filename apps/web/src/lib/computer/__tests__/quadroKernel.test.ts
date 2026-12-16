/**
 * Quadro que nunca chega (reteste produção 2026-12-15): o browser do
 * Kernel nasce nomeado pelo id durável e outra instância RECONECTA no
 * mesmo browser (GET pelo nome) em vez de criar/vazar outro; falha de
 * re-attach não mata a sessão durável nem some sem erro; detalhe de
 * erro nunca carrega URL com credencial.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createKernelBrowser,
  getKernelBrowser,
  resolveKernelBrowser,
  KERNEL_DEFAULT_MAX_SESSION_MS,
} from "../providers/kernel";
import { sanitizeComputerErrorDetail } from "../providers/browserless";
import { MemorySessionStore } from "../store";
import { ComputerSessionManager } from "../sessionManager";
import {
  ComputerProviderError,
  type ComputerProvider,
} from "../provider";
import { fakeSession } from "./fakes";

const config = { apiKey: "chave-teste", maxSessionMs: KERNEL_DEFAULT_MAX_SESSION_MS };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const browserPayload = {
  session_id: "sess-1",
  cdp_ws_url: "wss://proxy.exemplo.onkernel.com/browser/cdp?jwt=segredo",
};

describe("kernel — browser nomeado e recuperável entre instâncias", () => {
  it("cria com name = id durável da sessão", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(browserPayload)) as unknown as typeof fetch;
    await createKernelBrowser(config, fetchImpl, "cmp-123");
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(init.body)).toMatchObject({ headless: true, name: "cmp-123" });
  });

  it("GET pelo nome recupera o mesmo browser; 404 vira null", async () => {
    const found = vi.fn(async () => jsonResponse(browserPayload)) as unknown as typeof fetch;
    await expect(getKernelBrowser(config, "cmp-123", found)).resolves.toEqual({
      sessionId: "sess-1",
      cdpWsUrl: browserPayload.cdp_ws_url,
    });
    const [url] = (found as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://api.onkernel.com/browsers/cmp-123");

    const missing = vi.fn(async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
    await expect(getKernelBrowser(config, "cmp-123", missing)).resolves.toBeNull();
  });

  it("resolve reusa o existente sem POST (não vaza browser novo)", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(browserPayload)) as unknown as typeof fetch;
    const resolved = await resolveKernelBrowser(config, "cmp-123", fetchImpl);
    expect(resolved.preExisting).toBe(true);
    expect(resolved.browser.sessionId).toBe("sess-1");
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });

  it("resolve cria nomeado quando não existe; corrida 409 recupera o do outro", async () => {
    let calls = 0;
    const create = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response("no", { status: 404 })
        : jsonResponse(browserPayload);
    }) as unknown as typeof fetch;
    const created = await resolveKernelBrowser(config, "cmp-123", create);
    expect(created.preExisting).toBe(false);

    let raceCalls = 0;
    const race = vi.fn(async () => {
      raceCalls += 1;
      if (raceCalls === 1) return new Response("no", { status: 404 });
      if (raceCalls === 2) return new Response("conflict", { status: 409 });
      return jsonResponse(browserPayload);
    }) as unknown as typeof fetch;
    const raced = await resolveKernelBrowser(config, "cmp-123", race);
    expect(raced.preExisting).toBe(true);
    expect(raced.browser.sessionId).toBe("sess-1");
  });

  it("erro de rede no GET não vira null (não cria segundo browser)", async () => {
    const failing = vi.fn(async () => {
      throw new Error("rede");
    }) as unknown as typeof fetch;
    await expect(getKernelBrowser(config, "cmp-123", failing)).rejects.toMatchObject({
      reason: "PROVIDER_UNAVAILABLE",
    });
  });
});

describe("sanitização do detalhe de erro", () => {
  it("remove URL de conexão com jwt e Bearer, mantém a causa", () => {
    const detail = sanitizeComputerErrorDetail(
      "connectOverCDP falhou em wss://proxy.onkernel.com/browser/cdp?jwt=abc.def com Bearer xyz"
    );
    expect(detail).not.toContain("abc.def");
    expect(detail).not.toContain("xyz");
    expect(detail).toContain("connectOverCDP falhou");
  });
});

describe("ensureSession — re-attach que falha não mata a sessão", () => {
  it("mantém registro vivo com erro nomeado, libera o canal e a próxima tentativa assume", async () => {
    let now = 1_700_000_000_000;
    const store = new MemorySessionStore({ now: () => now });
    const okProvider = (): ComputerProvider => ({
      kind: "kernel",
      isConfigured: () => true,
      limits: () => ({
        maxSessionMs: 30 * 60_000,
        maxConcurrentSessions: 1,
        monthlyBudgetUnits: 9960,
        notes: [],
      }),
      createSession: async ({ sessionId }) => fakeSession(sessionId ?? "fake", () => now),
    });
    const managerA = new ComputerSessionManager({
      store,
      now: () => now,
      channelInstance: "inst-a",
      channelLeaseMs: 12_000,
      providerFactory: okProvider,
    });
    const reserved = await managerA.reserve({ conversationId: "conv-1", userId: "user-1" });
    expect(reserved).toMatchObject({ ok: true });

    // Instância B depois do lease do canal de A expirar; provedor falha
    // na primeira tentativa (ex.: Kernel 503) e funciona na segunda.
    now += 13_000;
    let attempts = 0;
    const flakyProvider = (): ComputerProvider => ({
      ...okProvider(),
      createSession: async ({ sessionId }) => {
        attempts += 1;
        if (attempts === 1) {
          throw new ComputerProviderError(
            "PROVIDER_UNAVAILABLE",
            "Kernel respondeu 503 ao recuperar o navegador."
          );
        }
        return fakeSession(sessionId ?? "fake", () => now);
      },
    });
    const managerB = new ComputerSessionManager({
      store,
      now: () => now,
      channelInstance: "inst-b",
      channelLeaseMs: 12_000,
      providerFactory: flakyProvider,
    });

    await expect(managerB.ensureSession("conv-1", "user-1")).resolves.toBeNull();
    const view = await managerB.durableView("conv-1", "user-1");
    // NÃO caiu para desligado: sessão viva, causa nomeada na view.
    expect(view.status).toBe("ready");
    expect(view.error).toContain("503");
    expect(view.channelOwner).toBe("free");

    const recovered = await managerB.ensureSession("conv-1", "user-1");
    expect(recovered).not.toBeNull();
    expect(attempts).toBe(2);
  });
});
