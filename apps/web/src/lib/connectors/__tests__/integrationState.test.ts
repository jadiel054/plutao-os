import { describe, expect, it } from "vitest";
import { computerVaultLabel, resolveIntegrationState, vaultLoginSaved } from "../integrationState";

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
