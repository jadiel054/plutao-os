/**
 * Provedor Kernel (navegador hospedado recomendado) + seleção honesta.
 *
 * Sem chave real: tudo aqui é config/seleção e API mockada. A prova de
 * sessão real só fecha com a conta do dono (KERNEL_API_KEY na Vercel).
 */
import { describe, expect, it, vi } from "vitest";
import {
  createKernelBrowser,
  createKernelProvider,
  deleteKernelBrowser,
  readKernelConfig,
  KERNEL_DEFAULT_MAX_SESSION_MS,
  KERNEL_IDLE_TIMEOUT_SECONDS,
  KERNEL_MAX_SESSION_MS_CAP,
} from "../providers/kernel";
import { describeComputerProviderStatus, providerKindFromEnv } from "../workspace";
import { ComputerProviderError } from "../provider";

describe("kernel — config", () => {
  it("sem KERNEL_API_KEY: null (fail-closed, nada abre)", () => {
    expect(readKernelConfig({})).toBeNull();
    expect(readKernelConfig({ KERNEL_API_KEY: "  " })).toBeNull();
  });

  it("com chave: padrão 30 min, teto de segurança respeitado", () => {
    expect(readKernelConfig({ KERNEL_API_KEY: "k" })?.maxSessionMs).toBe(
      KERNEL_DEFAULT_MAX_SESSION_MS
    );
    expect(
      readKernelConfig({ KERNEL_API_KEY: "k", KERNEL_MAX_SESSION_MS: "999999999" })?.maxSessionMs
    ).toBe(KERNEL_MAX_SESSION_MS_CAP);
    expect(
      readKernelConfig({ KERNEL_API_KEY: "k", KERNEL_MAX_SESSION_MS: "lixo" })?.maxSessionMs
    ).toBe(KERNEL_DEFAULT_MAX_SESSION_MS);
  });
});

describe("kernel — seleção de provedor", () => {
  it("preferência executável vence; preferência sem configuração cai para o executável", () => {
    expect(
      providerKindFromEnv({ PLUTAO_COMPUTER_PROVIDER: "kernel", KERNEL_API_KEY: "k" })
    ).toBe("kernel");
    // Preferência browserless sem token não bloqueia: Kernel executável assume.
    expect(
      providerKindFromEnv({ PLUTAO_COMPUTER_PROVIDER: "browserless", KERNEL_API_KEY: "k" })
    ).toBe("kernel");
    // Sem nenhum executável, a preferência só nomeia o bloqueio.
    expect(providerKindFromEnv({ PLUTAO_COMPUTER_PROVIDER: "self-hosted" })).toBe("self-hosted");
  });

  it("sem seleção: Kernel quando a chave existe, legado sem ela", () => {
    expect(providerKindFromEnv({ KERNEL_API_KEY: "k" })).toBe("kernel");
    expect(providerKindFromEnv({})).toBe("browserless");
  });

  it("kernel selecionado sem chave: bloqueado nomeando KERNEL_API_KEY", () => {
    const status = describeComputerProviderStatus({ PLUTAO_COMPUTER_PROVIDER: "kernel" });
    expect(status.kind).toBe("kernel");
    expect(status.configured).toBe(false);
    expect(status.missingEnvNames).toEqual(["KERNEL_API_KEY"]);
    expect(status.message).toMatch(/nunca é digitada nesta tela/);
    expect(status.activeKind).toBeNull();
    expect(status.preferredKind).toBe("kernel");
  });

  it("kernel com chave: configurado", () => {
    const status = describeComputerProviderStatus({ KERNEL_API_KEY: "k" });
    expect(status.kind).toBe("kernel");
    expect(status.configured).toBe(true);
    expect(status.missingEnvNames).toEqual([]);
  });
});

describe("kernel — API mockada", () => {
  const config = { apiKey: "chave-teste", maxSessionMs: KERNEL_DEFAULT_MAX_SESSION_MS };

  it("cria browser HEADLESS com timeout de inatividade e devolve a URL CDP", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          session_id: "sess-1",
          cdp_ws_url: "wss://proxy.exemplo.onkernel.com/browser/cdp?jwt=abc",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;
    const browser = await createKernelBrowser(config, fetchImpl);
    expect(browser.sessionId).toBe("sess-1");
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://api.onkernel.com/browsers");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer chave-teste");
    expect(JSON.parse(init.body)).toEqual({
      headless: true,
      timeout_seconds: KERNEL_IDLE_TIMEOUT_SECONDS,
    });
  });

  it("401 vira NOT_AUTHORIZED sem vazar a chave", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    await expect(createKernelBrowser(config, fetchImpl)).rejects.toMatchObject({
      reason: "NOT_AUTHORIZED",
    });
    await expect(createKernelBrowser(config, fetchImpl)).rejects.not.toThrow(/chave-teste/);
  });

  it("429 vira QUOTA_EXHAUSTED; resposta sem URL vira PROVIDER_UNAVAILABLE", async () => {
    const quota = vi.fn(async () => new Response("no", { status: 429 })) as unknown as typeof fetch;
    await expect(createKernelBrowser(config, quota)).rejects.toMatchObject({
      reason: "QUOTA_EXHAUSTED",
    });
    const empty = vi.fn(async () =>
      new Response(JSON.stringify({}), { status: 200 })
    ) as unknown as typeof fetch;
    await expect(createKernelBrowser(config, empty)).rejects.toMatchObject({
      reason: "PROVIDER_UNAVAILABLE",
    });
  });

  it("delete libera o browser remoto e nunca lança", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    await deleteKernelBrowser(config, "sess/1", fetchImpl);
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://api.onkernel.com/browsers/sess%2F1");
    expect(init.method).toBe("DELETE");
    const failing = vi.fn(async () => {
      throw new Error("rede");
    }) as unknown as typeof fetch;
    await expect(deleteKernelBrowser(config, "sess-1", failing)).resolves.toBeUndefined();
  });

  it("provedor sem chave recusa sessão; limites nomeiam headless e crédito", async () => {
    const provider = createKernelProvider({ apiKey: "", maxSessionMs: 60_000 });
    expect(provider.kind).toBe("kernel");
    expect(provider.isConfigured()).toBe(false);
    await expect(
      provider.createSession({ conversationId: "c", userId: "u" })
    ).rejects.toBeInstanceOf(ComputerProviderError);
    const notes = createKernelProvider(config).limits().notes.join(" ");
    expect(notes).toMatch(/headless/);
    expect(notes).toMatch(/GitHub Actions não precisam de chave/);
  });
});
