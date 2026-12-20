/**
 * Estado de integração único — fonte de verdade de TODAS as superfícies
 * (/conectores, sala do bot, /bots): conectado/expirado/atenção/
 * desconectado nunca se contradizem entre telas.
 *
 * Três origens, uma derivação:
 *  1. Conector do catálogo (OAuth/token) — `resolveIntegrationState`.
 *  2. Servidor MCP personalizado — `resolveMcpIntegrationState`. É a
 *     mesma conta que /conectores mostra ("Kiwify — Conectado · OAuth
 *     autorizado · 15 ferramentas"); a sala lê daqui, não inventa.
 *  3. Plataforma operada pelo computador + cofre (sem conector nem
 *     MCP) — `computerVaultLabel` ("login guardado: sim/não"), nunca
 *     "conectado" de conector que não existe.
 *
 * `resolvePlatformIntegrationState` junta 2+3: se existe servidor MCP
 * da plataforma, o estado dele vence o rótulo computador+cofre (era a
 * contradição da bateria: /conectores dizia Kiwify conectado via MCP
 * e a sala dizia "Sem conector… login guardado: verificando…").
 */
import { deriveConnectorDisplayState, type ConnectorDisplayState } from "./listing";
import type { ConnectorStatus } from "@plutao/domain";
import type { CustomMcpServerRecord } from "@/lib/mcp/customServersView";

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

export type ComputerVaultPlatform = (typeof COMPUTER_VAULT_PLATFORMS)[number];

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

// ---------------------------------------------------------------------------
// MCP personalizado — mesma derivação em /conectores e na sala do bot.
// ---------------------------------------------------------------------------

export type McpIntegrationState = IntegrationState & {
  /** Ferramentas reais listadas pelo servidor (0 = ainda não listadas). */
  toolCount: number;
  oauthAuthorized: boolean;
};

export type McpServerLike = Pick<
  CustomMcpServerRecord,
  "name" | "url" | "state" | "oauthStatus" | "tools"
>;

/**
 * Rótulo único do servidor MCP. Conectado de verdade exige teste ok
 * (`state === "connected"`); OAuth autorizado sem teste concluído é
 * "atenção", nunca "conectado" — e o inverso (conectado sem OAuth,
 * ex.: credencial própria) continua conectado, sem inventar OAuth.
 */
export function resolveMcpIntegrationState(
  server: McpServerLike | null | undefined
): McpIntegrationState {
  if (!server) {
    return { state: "disconnected", label: LABEL.disconnected, connected: false, toolCount: 0, oauthAuthorized: false };
  }
  const toolCount = Array.isArray(server.tools) ? server.tools.length : 0;
  const oauthAuthorized = server.oauthStatus === "authorized";
  const toolsPart = toolCount > 0 ? ` · ${toolCount} ferramenta${toolCount === 1 ? "" : "s"}` : "";

  if (server.state === "connected") {
    return {
      state: "connected",
      label: `Conectado${oauthAuthorized ? " · OAuth autorizado" : ""}${toolsPart}`,
      connected: true,
      toolCount,
      oauthAuthorized,
    };
  }
  if (server.oauthStatus === "expired" || server.oauthStatus === "needs_reauth") {
    return {
      state: "expired",
      label: `OAuth expirado — autorize de novo${toolsPart}`,
      connected: false,
      toolCount,
      oauthAuthorized,
    };
  }
  if (server.state === "error") {
    return {
      state: "attention",
      label: `Erro no último teste${oauthAuthorized ? " · OAuth autorizado" : ""}${toolsPart}`,
      connected: false,
      toolCount,
      oauthAuthorized,
    };
  }
  // untested: registrado (talvez OAuth ok), mas nenhuma ferramenta provada.
  return {
    state: oauthAuthorized ? "attention" : "disconnected",
    label: oauthAuthorized
      ? `OAuth autorizado · aguardando teste${toolsPart}`
      : `Registrado · nunca testado${toolsPart}`,
    connected: false,
    toolCount,
    oauthAuthorized,
  };
}

/** Servidor MCP que representa a plataforma (nome ou host da URL). */
export function matchMcpServerForPlatform<T extends McpServerLike>(
  servers: readonly T[] | null | undefined,
  platform: Pick<ComputerVaultPlatform, "id" | "label" | "hostIncludes">
): T | null {
  if (!servers || servers.length === 0) return null;
  const needle = platform.hostIncludes.toLowerCase();
  const matches = servers.filter((server) => {
    if (server.name.trim().toLowerCase() === platform.label.toLowerCase()) return true;
    try {
      return new URL(server.url).hostname.toLowerCase().includes(needle);
    } catch {
      return server.url.toLowerCase().includes(needle);
    }
  });
  if (matches.length === 0) return null;
  // Se houver duplicados, o conectado é a verdade exibida em /conectores.
  return matches.find((s) => resolveMcpIntegrationState(s).connected) ?? matches[0];
}

export type PlatformIntegrationState = IntegrationState & {
  /** De onde veio o estado: MCP conectado/registrado ou computador+cofre. */
  source: "mcp" | "computer_vault";
  toolCount: number;
  serverName: string | null;
};

/**
 * Estado da plataforma para qualquer superfície. MCP da plataforma
 * (quando existe) vence o rótulo computador+cofre; sem MCP, vale o
 * estado honesto do cofre. `vaultSaved === null` = ainda verificando
 * — só aparece quando NÃO há MCP, nunca escondendo um MCP conectado.
 */
export function resolvePlatformIntegrationState(input: {
  platform: Pick<ComputerVaultPlatform, "id" | "label" | "hostIncludes">;
  mcpServers?: readonly McpServerLike[] | null;
  vaultSaved: boolean | null;
}): PlatformIntegrationState {
  const server = matchMcpServerForPlatform(input.mcpServers, input.platform);
  if (server) {
    const mcp = resolveMcpIntegrationState(server);
    return { ...mcp, source: "mcp", serverName: server.name };
  }
  return {
    // Login no cofre não é conector conectado: estado segue desconectado.
    state: "disconnected",
    label: computerVaultLabel(input.vaultSaved),
    connected: false,
    source: "computer_vault",
    toolCount: 0,
    serverName: null,
  };
}
