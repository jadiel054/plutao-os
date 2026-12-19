/**
 * PR4 Sala do Bot — estado de integração único.
 * IntegrationsPanel (sala do bot) e a página Conectores (para onde a
 * ConnectorsSheet aponta) leem daqui: conectado/expirado/atenção/
 * desconectado nunca se contradizem entre telas.
 * Plataformas sem conector (Kiwify etc.) são via computador + cofre:
 * o estado honesto é "login guardado no cofre: sim/não", nunca
 * "conectado" de conector que não existe.
 */
import { deriveConnectorDisplayState, type ConnectorDisplayState } from "./listing";
import type { ConnectorStatus } from "@plutao/domain";

export type IntegrationState = {
  state: ConnectorDisplayState;
  label: string;
  connected: boolean;
};

const LABEL: Record<ConnectorDisplayState, string> = {
  connected: "conectado",
  expired: "expirado — reconecte",
  attention: "precisa de atenção",
  disconnected: "desconectado",
};

export function resolveIntegrationState(
  entry:
    | {
        status?: string | null;
        displayState?: string | null;
        tokenExpiresAt?: string | null;
        lastError?: string | null;
      }
    | null
    | undefined,
  now: Date = new Date()
): IntegrationState {
  if (!entry) return { state: "disconnected", label: LABEL.disconnected, connected: false };
  const known = ["connected", "attention", "expired", "disconnected"] as const;
  let state: ConnectorDisplayState;
  if (entry.displayState && (known as readonly string[]).includes(entry.displayState)) {
    state = entry.displayState as ConnectorDisplayState;
    // displayState velho não vence token vencido agora.
    if (state === "connected" && entry.tokenExpiresAt) {
      const exp = new Date(entry.tokenExpiresAt);
      if (!Number.isNaN(exp.getTime()) && exp.getTime() <= now.getTime()) state = "expired";
    }
  } else {
    state = deriveConnectorDisplayState(
      {
        status: (entry.status ?? "disconnected") as ConnectorStatus,
        tokenExpiresAt: entry.tokenExpiresAt ?? null,
        lastError: entry.lastError ?? null,
      },
      now
    ).state;
  }
  return { state, label: LABEL[state], connected: state === "connected" };
}

/** Plataformas operadas pelo navegador do bot + cofre, sem conector. */
export const COMPUTER_VAULT_PLATFORMS = [
  { id: "kiwify", label: "Kiwify", hostIncludes: "kiwify" },
] as const;

export function vaultLoginSaved(
  credentials: Array<{ site?: string | null; purpose?: string | null }> | null | undefined,
  hostIncludes: string
): boolean {
  if (!credentials) return false;
  return credentials.some(
    (c) =>
      (c.purpose === "site_login" || !c.purpose) &&
      typeof c.site === "string" &&
      c.site.toLowerCase().includes(hostIncludes.toLowerCase())
  );
}

export function computerVaultLabel(saved: boolean | null): string {
  if (saved === null) return "via computador + cofre · login guardado: verificando…";
  return `via computador + cofre · login guardado: ${saved ? "sim" : "não"}`;
}
