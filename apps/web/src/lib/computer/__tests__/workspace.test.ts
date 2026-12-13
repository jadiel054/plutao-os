/**
 * Workspace de Navegador — estado bloqueado x operacional.
 *
 * Prova o contrato de honestidade: sem provedor configurado nada é aberto,
 * a página recebe o NOME da variável que falta e a lista de sessões continua
 * sendo lida do control plane (memória nos testes, mesma semântica do Neon).
 */
import { describe, expect, it } from "vitest";
import { MemorySessionStore } from "../store";
import { ComputerSessionManager } from "../sessionManager";
import {
  describeComputerProviderStatus,
  missingProviderEnvNames,
  providerKindFromEnv,
  splitWorkspaceSessions,
} from "../workspace";
import type { ComputerProvider } from "../provider";

const unconfiguredProvider: ComputerProvider = {
  kind: "browserless",
  isConfigured: () => false,
  limits: () => ({
    maxSessionMs: 120_000,
    maxConcurrentSessions: 1,
    monthlyBudgetUnits: 1000,
    notes: ["plano Free"],
  }),
  createSession: () => {
    throw new Error("não deveria abrir navegador sem configuração");
  },
};

function buildManager(store: MemorySessionStore, provider: ComputerProvider = unconfiguredProvider) {
  return new ComputerSessionManager({
    now: () => 1_700_000_000_000,
    providerFactory: () => provider,
    store,
    channelInstance: "instancia-teste",
  });
}

describe("workspace — status do provedor", () => {
  it("sem token: browserless bloqueado com o NOME da variável que falta", () => {
    const status = describeComputerProviderStatus({});
    expect(status.kind).toBe("browserless");
    expect(status.configured).toBe(false);
    expect(status.missingEnvNames).toEqual(["BROWSERLESS_API_TOKEN"]);
    expect(status.message).toMatch(/Nenhum provedor/);
    expect(status.activeKind).toBeNull();
    expect(status.detected).toHaveLength(3);
  });

  it("self-hosted selecionado sem endpoint: aponta SELF_HOSTED_COMPUTER_ENDPOINT", () => {
    const env = { PLUTAO_COMPUTER_PROVIDER: "self-hosted" };
    expect(providerKindFromEnv(env)).toBe("self-hosted");
    expect(missingProviderEnvNames("self-hosted", env)).toEqual(["SELF_HOSTED_COMPUTER_ENDPOINT"]);
    const status = describeComputerProviderStatus(env);
    expect(status.configured).toBe(false);
    expect(status.message).toMatch(/Nenhum provedor/);
    expect(status.preferredKind).toBe("self-hosted");
    expect(status.activeKind).toBeNull();
  });

  it("com token/endpoint: configurado e sem mensagem de bloqueio", () => {
    expect(describeComputerProviderStatus({ BROWSERLESS_API_TOKEN: "tok" })).toMatchObject({
      configured: true,
      missingEnvNames: [],
      message: null,
    });
    expect(
      describeComputerProviderStatus({
        PLUTAO_COMPUTER_PROVIDER: "self-hosted",
        SELF_HOSTED_COMPUTER_ENDPOINT: "wss://navegador.local/chromium",
      }).configured
    ).toBe(true);
  });

  it("não vaza valores das variáveis na descrição", () => {
    const status = describeComputerProviderStatus({ BROWSERLESS_API_TOKEN: "segredo-super-secreto" });
    expect(JSON.stringify(status)).not.toContain("segredo-super-secreto");
  });
});

describe("workspace — reserva bloqueada sem provedor", () => {
  it("reserve recusa com PROVIDER_UNCONFIGURED e não cria sessão", async () => {
    const store = new MemorySessionStore();
    const manager = buildManager(store);
    const result = await manager.reserve({ conversationId: "conv-1", userId: "user-1" });
    expect(result).toEqual({ ok: false, reason: "PROVIDER_UNCONFIGURED" });
    await expect(manager.listUserSessions("user-1")).resolves.toEqual([]);
  });
});

describe("workspace — listagem de sessões do usuário", () => {
  const base = { provider: "browserless" as const, monthlyBudgetUnits: 1000 };

  it("separa sessões vivas do histórico e isola por usuário", async () => {
    const store = new MemorySessionStore();
    const lease = Date.now() + 60_000;
    await store.tryReserve({
      sessionId: "s-antiga",
      conversationId: "conv-1",
      userId: "user-1",
      leaseExpiresAt: lease,
      ...base,
    });
    await store.close("s-antiga", "closed");
    await store.tryReserve({
      sessionId: "s-viva",
      conversationId: "conv-2",
      userId: "user-1",
      leaseExpiresAt: lease,
      ...base,
    });
    await store.tryReserve({
      sessionId: "s-outro",
      conversationId: "conv-3",
      userId: "user-2",
      leaseExpiresAt: lease,
      ...base,
    });

    const sessions = await store.listByUser("user-1");
    expect(sessions.map((s) => s.id).sort()).toEqual(["s-antiga", "s-viva"]);
    // Resumo saneado: sem canal/lease de canal nem token.
    expect(Object.keys(sessions[0])).not.toContain("channelInstance");
    expect(JSON.stringify(sessions)).not.toContain("channel");

    const { live, recent } = splitWorkspaceSessions(sessions);
    expect(live.map((s) => s.id)).toEqual(["s-viva"]);
    expect(recent.map((s) => s.id)).toEqual(["s-antiga"]);
  });

  it("respeita o limite de itens retornados", async () => {
    const store = new MemorySessionStore();
    for (let i = 0; i < 5; i++) {
      await store.tryReserve({
        sessionId: `s-${i}`,
        conversationId: `conv-${i}`,
        userId: "user-1",
        leaseExpiresAt: Date.now() + 60_000 + i,
        ...base,
      });
      await store.close(`s-${i}`, "closed");
    }
    await expect(store.listByUser("user-1", 2)).resolves.toHaveLength(2);
  });

  it("manager expõe a listagem durável usada pela rota do workspace", async () => {
    const store = new MemorySessionStore();
    const manager = buildManager(store);
    await store.tryReserve({
      sessionId: "s-1",
      conversationId: "conv-1",
      userId: "user-1",
      leaseExpiresAt: Date.now() + 60_000,
      ...base,
    });
    const sessions = await manager.listUserSessions("user-1");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: "s-1",
      conversationId: "conv-1",
      status: "creating",
      provider: "browserless",
      controller: "agent",
      closedAt: null,
    });
  });
});
