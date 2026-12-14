/**
 * Conectores MCP / OAuth — produto Plutão
 *
 * Estados obrigatórios (não é “conectado ✓” vazio):
 *   disconnected → authorizing → connected
 *   connected → reconnecting → connected | error
 *   * → error → disconnected | authorizing (reconectar)
 */

export type ConnectorProviderId =
  | "github"
  | "vercel"
  | "neon"
  | "stripe"
  | "supabase"
  | "telegram"
  | "cloudflare"
  | "render"
  | "slack"
  | "meta"
  | "youtube"
  | "artemis"
  | "maestro"
  | "appium"
  | "playwright"
  | "androidworld"
  // Servidores MCP personalizados registrados pelo usuário (fatia 6):
  // provider genérico do runtime cliente MCP; cada servidor é uma linha
  // própria (custom_mcp_servers), nunca um conector do catálogo.
  | "mcp";

export type ConnectorStatus =
  | "disconnected"
  | "authorizing"
  | "connected"
  | "reconnecting"
  | "error";

export type ConnectorCapability = {
  name: string;
  description?: string;
  /** Origem: mcp_tool | rest_api */
  kind: "mcp_tool" | "rest_api";
  /** Modo de operação: read (padrão) ou write (exige gate de aprovação) */
  mode?: "read" | "write";
};

export type ConnectorPublicView = {
  id: string;
  provider: ConnectorProviderId;
  displayName: string;
  status: ConnectorStatus;
  serverUrl: string | null;
  accountLogin: string | null;
  accountLabel: string | null;
  capabilities: ConnectorCapability[];
  scopes: string[];
  lastError: string | null;
  connectedAt: string | null;
  /** Expiração do token informada pelo provedor (null = não informada / sem expiração). */
  tokenExpiresAt: string | null;
  updatedAt: string;
};

export type ConnectorCatalogEntry = {
  provider: ConnectorProviderId;
  displayName: string;
  description: string;
  /** Escopos OAuth pedidos na autorização */
  defaultScopes: string[];
  /** URL do servidor MCP quando aplicável (informativa na UI) */
  defaultServerUrl: string | null;
};

/** Catálogo V1 — GitHub + Vercel (Wave A). */
export const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
  {
    provider: "github",
    displayName: "GitHub",
    description:
      "Repositórios, issues, pull requests e actions da sua conta. OAuth real; o Executor só usa o que estiver conectado.",
    defaultScopes: ["repo", "read:user", "workflow"],
    defaultServerUrl: "https://api.github.com",
  },
  {
    provider: "vercel",
    displayName: "Vercel",
    description:
      "Projetos, deployments e logs. Integration OAuth oficial ou Access Token de escopo mínimo; token cifrado, nunca no chat.",
    defaultScopes: [],
    defaultServerUrl: "https://api.vercel.com",
  },
  {
    provider: "neon",
    displayName: "Neon",
    description:
      "Postgres serverless: projetos, branches e bancos de dados da sua conta Neon. API Key pessoal cifrada.",
    defaultScopes: [],
    defaultServerUrl: "https://console.neon.tech/api/v2",
  },
  {
    provider: "stripe",
    displayName: "Stripe",
    description:
      "Finanças e pagamentos: saldo, produtos, clientes, cobranças e assinaturas. Restricted / Secret API Key cifrada.",
    defaultScopes: [],
    defaultServerUrl: "https://api.stripe.com/v1",
  },
  {
    provider: "supabase",
    displayName: "Supabase",
    description:
      "Auth, Postgres, storage e edge. Personal Access Token (PAT) do Supabase e par opcional project_url / service_role_key. Cifrados e protegidos.",
    defaultScopes: [],
    defaultServerUrl: "https://api.supabase.com",
  },
  {
    provider: "telegram",
    displayName: "Telegram",
    description:
      "Bot do Telegram via Bot Token do @BotFather. Envio de mensagens e leitura de updates com restrição de chat_id e token mascarado.",
    defaultScopes: [],
    defaultServerUrl: "https://api.telegram.org",
  },
  {
    provider: "cloudflare",
    displayName: "Cloudflare",
    description:
      "Zones, DNS, Pages e Workers da sua conta Cloudflare via API Token cifrado.",
    defaultScopes: [],
    defaultServerUrl: "https://api.cloudflare.com/client/v4",
  },
  {
    provider: "render",
    displayName: "Render",
    description:
      "Serviços, deploys e variáveis de ambiente da sua conta Render via API Key cifrada.",
    defaultScopes: [],
    defaultServerUrl: "https://api.render.com/v1",
  },
  {
    provider: "slack",
    displayName: "Slack",
    description:
      "Canais, histórico e mensagens do seu workspace Slack via OAuth oficial (user token). Ferramentas ficam em modo de configuração até haver runner dedicado.",
    defaultScopes: [
      "identity.basic",
      "identity.email",
      "channels:read",
      "channels:history",
      "chat:write",
      "users:read",
      "team:read",
    ],
    defaultServerUrl: "https://slack.com/api",
  },
  {
    provider: "meta",
    displayName: "Meta (Instagram/Facebook)",
    description:
      "Páginas do Facebook e contas profissionais do Instagram via Graph API. OAuth do Meta exige app aprovado, Página e conta Instagram Business; ferramentas ficam em modo de configuração até haver runner dedicado.",
    defaultScopes: [
      "public_profile",
      "pages_show_list",
      "pages_read_engagement",
      "instagram_basic",
      "instagram_manage_insights",
    ],
    defaultServerUrl: "https://graph.facebook.com/v21.0",
  },
  {
    provider: "youtube",
    displayName: "YouTube",
    description:
      "Canal próprio via YouTube Data API v3. Publicação de Shorts pelo Bot Loja usa OAuth do canal com refresh token guardado no cofre do bot e mandato escopado; sem runner genérico.",
    defaultScopes: ["https://www.googleapis.com/auth/youtube.upload"],
    defaultServerUrl: "https://www.googleapis.com/youtube/v3",
  },
];

const STATUS_TRANSITIONS: Record<ConnectorStatus, ConnectorStatus[]> = {
  disconnected: ["authorizing"],
  authorizing: ["connected", "error", "disconnected"],
  connected: ["reconnecting", "disconnected", "error"],
  reconnecting: ["connected", "error", "disconnected"],
  error: ["authorizing", "disconnected", "reconnecting"],
};

export function canTransitionConnector(
  from: ConnectorStatus,
  to: ConnectorStatus
): boolean {
  return STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}

export function getCatalogEntry(
  provider: ConnectorProviderId
): ConnectorCatalogEntry | undefined {
  return CONNECTOR_CATALOG.find((c) => c.provider === provider);
}
