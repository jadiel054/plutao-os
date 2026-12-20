import { describe, expect, it } from "vitest";
import {
  COMPUTER_VAULT_PLATFORMS,
  computerVaultLabel,
  matchMcpServerForPlatform,
  resolveIntegrationState,
  resolveMcpIntegrationState,
  resolvePlatformIntegrationState,
  vaultLoginSaved,
} from "../integrationState";

describe("resolveIntegrationState", () => {
  it("conectado, expirado e desconectado sem contradição", () => {
    expect(resolveIntegrationState({ status: "connected" }).state).toBe("connected");
    expect(resolveIntegrationState({ status: "connected", tokenExpiresAt: "2020-01-01T00:00:00Z" }).state).toBe("expired");
    expect(resolveIntegrationState({ displayState: "connected", tokenExpiresAt: "2020-01-01T00:00:00Z" }).label).toContain("expirado");
    expect(resolveIntegrationState(undefined).state).toBe("disconnected");
    expect(resolveIntegrationState({ status: "error" }).state).toBe("attention");
  });
  it("Kiwify é computador+cofre, login guardado sim/não", () => {
    expect(vaultLoginSaved([{ site: "https://kiwify.com.br", purpose: "site_login" }], "kiwify")).toBe(true);
    expect(vaultLoginSaved([], "kiwify")).toBe(false);
    expect(computerVaultLabel(true)).toContain("login guardado: sim");
    expect(computerVaultLabel(false)).toContain("login guardado: não");
  });
});

const kiwifyPlatform = COMPUTER_VAULT_PLATFORMS[0];
const kiwifyMcp = {
  name: "Kiwify",
  url: "https://mcp.kiwify.com.br/mcp",
  state: "connected" as const,
  oauthStatus: "authorized" as const,
  tools: Array.from({ length: 15 }, (_, i) => ({
    name: `tool_${i}`,
    description: "",
    readOnly: true,
  })),
};

describe("verdade única MCP (bateria: /conectores × sala)", () => {
  it("MCP conectado tem um rótulo só, com OAuth e contagem real", () => {
    const state = resolveMcpIntegrationState(kiwifyMcp);
    expect(state.connected).toBe(true);
    expect(state.label).toBe("Conectado · OAuth autorizado · 15 ferramentas");
    expect(state.toolCount).toBe(15);
  });

  it("OAuth autorizado sem teste não vira conectado", () => {
    const state = resolveMcpIntegrationState({ ...kiwifyMcp, state: "untested" as const });
    expect(state.connected).toBe(false);
    expect(state.label).toContain("aguardando teste");
  });

  it("plataforma com MCP conectado nunca cai para 'verificando'", () => {
    const state = resolvePlatformIntegrationState({
      platform: kiwifyPlatform,
      mcpServers: [kiwifyMcp],
      vaultSaved: null,
    });
    expect(state.source).toBe("mcp");
    expect(state.connected).toBe(true);
    expect(state.label).toBe("Conectado · OAuth autorizado · 15 ferramentas");
    expect(state.label).not.toContain("verificando");
  });

  it("plataforma sem MCP mantém o rótulo honesto do cofre", () => {
    const state = resolvePlatformIntegrationState({
      platform: kiwifyPlatform,
      mcpServers: [],
      vaultSaved: false,
    });
    expect(state.source).toBe("computer_vault");
    expect(state.connected).toBe(false);
    expect(state.label).toContain("login guardado: não");
  });

  it("casa MCP por host; duplicado conectado vence", () => {
    const other = { ...kiwifyMcp, name: "Minha loja", state: "error" as const };
    expect(matchMcpServerForPlatform([other], kiwifyPlatform)?.name).toBe("Minha loja");
    expect(matchMcpServerForPlatform([other, kiwifyMcp], kiwifyPlatform)?.name).toBe("Kiwify");
    expect(
      matchMcpServerForPlatform(
        [{ ...kiwifyMcp, name: "Tabsus", url: "https://mcp.c8x.app/mcp" }],
        kiwifyPlatform
      )
    ).toBeNull();
  });
});
