/**
 * Conectores — listagem sanitizada e estados derivados.
 *
 * Regras:
 * - Só campos allowlisted saem daqui; tokens, refresh tokens, oauthState e
 *   qualquer campo desconhecido do registro são descartados.
 * - `lastError` passa pelo sanitizador central (nenhum segredo vaza para a UI).
 * - O estado exibido é derivado do estado real + expiração do token:
 *     connected | attention | expired | disconnected
 *   (authorizing/reconnecting e erros caem em "attention").
 */
import type {
  ConnectorCapability,
  ConnectorProviderId,
  ConnectorPublicView,
  ConnectorStatus,
} from "@plutao/domain";
import { CONNECTOR_MANIFESTS, getConnectorManifest } from "./manifests";
import type { ConnectorManifest } from "./manifests/types";
import { sanitizeError } from "@/lib/security/sanitize";

export const CONNECTOR_DISPLAY_STATES = [
  "connected",
  "attention",
  "expired",
  "disconnected",
] as const;

export type ConnectorDisplayState = (typeof CONNECTOR_DISPLAY_STATES)[number];

export type ConnectorListingCapability = ConnectorCapability & {
  /** false = declarada no manifesto, mas execução bloqueada (requer configuração). */
  enabled: boolean;
  blockedReason: string | null;
};

export type CapabilityStatusMap = Record<
  string,
  { enabled: boolean; reason: string | null }
>;

/**
 * Verdade operacional de cada conector (fatia 5 / F7): o que executa de
 * verdade hoje, sem prometer o que não roda.
 * - full: executor real alcançável pelo agente.
 * - partial: leituras reais no chat; fora de missões/bots.
 * - fail_closed: casca intencional — conectar não libera ferramenta.
 * - vault: a credencial que executa mora no cofre do Bot Loja, não aqui.
 */
export type ConnectorHonestyLevel = "full" | "partial" | "fail_closed" | "vault";

export type ConnectorHonesty = {
  level: ConnectorHonestyLevel;
  label: string;
  detail: string;
  /** false = conectar nesta página não é o caminho (cofre do bot). */
  connectableHere: boolean;
  /** true = botão testar faz leitura segura no provedor. */
  testable: boolean;
  /** Para onde ir quando a credencial real mora fora daqui. */
  actionHref?: string;
  actionLabel?: string;
};

const FULL: ConnectorHonesty = {
  level: "full",
  label: "Funciona de verdade",
  detail: "Executor real alcançável pelo agente; escritas passam pelo portão de aprovação.",
  connectableHere: true,
  testable: true,
};

export const CONNECTOR_HONESTY: Record<string, ConnectorHonesty> = {
  github: FULL,
  vercel: FULL,
  supabase: FULL,
  telegram: FULL,
  cloudflare: FULL,
  render: FULL,
  neon: {
    level: "partial",
    label: "Parcial — leitura no chat",
    detail:
      "Projetos, branches e bancos são consultáveis no chat com a Nix. Ainda não é ferramenta de missões nem de bots.",
    connectableHere: true,
    testable: true,
  },
  stripe: {
    level: "partial",
    label: "Parcial — leitura no chat",
    detail:
      "Saldo, produtos, clientes, cobranças e assinaturas são consultáveis no chat com a Nix. Ainda não é ferramenta de missões nem de bots.",
    connectableHere: true,
    testable: true,
  },
  slack: {
    level: "fail_closed",
    label: "Casca — nada executa",
    detail:
      "Conectar não libera ferramenta nenhuma: as capacidades estão bloqueadas de propósito (fail-closed) até existir executor dedicado.",
    connectableHere: true,
    testable: false,
  },
  meta: {
    level: "vault",
    label: "Publica pelo cofre do bot",
    detail:
      "Quem publica Reel é o Bot Loja, com o token guardado no cofre dele e mandato seu. Conectar o Meta aqui não é o que publica, e as leituras (perfil/páginas/mídia) estão bloqueadas de propósito.",
    connectableHere: false,
    testable: false,
    actionHref: "/bots/loja",
    actionLabel: "Abrir o Bot Loja (aba Cofre)",
  },
  youtube: {
    level: "vault",
    label: "Publica pelo cofre do bot",
    detail:
      "Quem publica Short é o Bot Loja, com a credencial OAuth guardada no cofre dele e mandato seu. Não há botão de conectar aqui porque essa página não guarda essa credencial.",
    connectableHere: false,
    testable: false,
    actionHref: "/bots/loja",
    actionLabel: "Abrir o Bot Loja (aba Cofre)",
  },
};

export function connectorHonesty(provider: string): ConnectorHonesty {
  return (
    CONNECTOR_HONESTY[provider] ?? {
      level: "fail_closed",
      label: "Sem executor conhecido",
      detail: "Nenhum executor conhecido para este provedor; nada é prometido.",
      connectableHere: false,
      testable: false,
    }
  );
}

export type ConnectorListingEntry = Omit<ConnectorPublicView, "capabilities"> & {
  honesty: ConnectorHonesty;
  description: string;
  category: string;
  authMode: "oauth" | "token" | "internal";
  displayState: ConnectorDisplayState;
  /** Texto curto explicando o estado (expiração, erro, pendência). */
  stateReason: string;
  capabilities: ConnectorListingCapability[];
  /** true = nenhuma ferramenta executável hoje (mostrar "requer configuração"). */
  requiresConfiguration: boolean;
  /** O que é preciso para conectar (env vars do OAuth ou token/escopos). */
  credentialRequirements: string[];
  /** null = não se aplica (token/interno) ou desconhecido. */
  oauthConfigured: boolean | null;
};

export type ConnectorFilters = {
  query?: string;
  /** "todas" (ou vazio) = sem filtro de categoria. */
  category?: string;
  /** "todos" (ou vazio) = sem filtro de estado. */
  state?: ConnectorDisplayState | "todos";
};

export const DISPLAY_STATE_LABEL: Record<ConnectorDisplayState, string> = {
  connected: "Conectado",
  attention: "Atenção",
  expired: "Expirado",
  disconnected: "Desconectado",
};

export const CONNECTOR_STATUS_LABEL: Record<ConnectorStatus, string> = {
  disconnected: "Desconectado",
  authorizing: "Autorizando…",
  connected: "Conectado",
  reconnecting: "Reconectando…",
  error: "Erro de conexão",
};

export const CATEGORY_LABEL: Record<string, string> = {
  desenvolvedores: "Desenvolvedores",
  finanças: "Finanças",
  infra: "Infraestrutura",
  comunicacao: "Comunicação",
  social: "Social",
  automação: "Automação",
  mobile: "Mobile",
};

/** Janela em que um token prestes a expirar vira "atenção". */
export const TOKEN_EXPIRY_WARNING_MS = 7 * 24 * 60 * 60 * 1000;

const MAX_TEXT = 160;
const MAX_DESCRIPTION = 600;
const MAX_ERROR = 500;
const MAX_SCOPES = 40;
const MAX_SCOPE_LEN = 80;

const VALID_STATUS = new Set<ConnectorStatus>([
  "disconnected",
  "authorizing",
  "connected",
  "reconnecting",
  "error",
]);

export function categoryLabel(category: string): string {
  return CATEGORY_LABEL[category] ?? category.charAt(0).toUpperCase() + category.slice(1);
}

function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function safeText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  // Remove caracteres de controle e colapsa espaços; nunca confia no formato.
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function safeIsoDate(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function safeStringList(value: unknown, maxItems = MAX_SCOPES, maxLen = MAX_SCOPE_LEN): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const text = safeText(item, maxLen);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function deriveConnectorDisplayState(
  input: {
    status: ConnectorStatus;
    tokenExpiresAt?: string | null;
    lastError?: string | null;
  },
  now: Date = new Date()
): { state: ConnectorDisplayState; reason: string } {
  const expiry = safeIsoDate(input.tokenExpiresAt);
  const expiryDate = expiry ? new Date(expiry) : null;

  if (input.status === "error") {
    return {
      state: "attention",
      reason: "A última tentativa de conexão falhou. Revise o erro e reconecte.",
    };
  }
  if (input.status === "authorizing") {
    return {
      state: "attention",
      reason: "Autorização em andamento: conclua o fluxo no provedor para finalizar.",
    };
  }
  if (input.status === "reconnecting") {
    return {
      state: "attention",
      reason: "Reconexão em andamento: a credencial anterior não está em uso agora.",
    };
  }
  if (input.status === "disconnected") {
    return {
      state: "disconnected",
      reason: "Nenhuma credencial salva. Conecte para liberar as ferramentas deste provedor.",
    };
  }

  if (expiryDate && expiryDate.getTime() <= now.getTime()) {
    return {
      state: "expired",
      reason: `Token expirou em ${expiryDate.toLocaleString("pt-BR")}. Reconecte para renovar.`,
    };
  }
  if (expiryDate && expiryDate.getTime() - now.getTime() <= TOKEN_EXPIRY_WARNING_MS) {
    return {
      state: "attention",
      reason: `Token expira em ${expiryDate.toLocaleString("pt-BR")}. Reconecte antes do vencimento.`,
    };
  }
  if (expiryDate) {
    return {
      state: "connected",
      reason: `Credencial válida até ${expiryDate.toLocaleString("pt-BR")}.`,
    };
  }
  return {
    state: "connected",
    reason: "Credencial ativa; o provedor não informou data de expiração.",
  };
}

export function getCredentialRequirements(manifest: ConnectorManifest): string[] {
  const requirements: string[] = [];
  if (manifest.oauth) {
    requirements.push(
      `App OAuth configurado com ${manifest.oauth.clientIdEnv} e ${manifest.oauth.clientSecretEnv}`
    );
    if (manifest.defaultScopes?.length) {
      requirements.push(`Escopos solicitados: ${manifest.defaultScopes.join(", ")}`);
    }
  }
  if (manifest.tokenConfig) {
    const label = manifest.tokenConfig.label ?? "Token / API Key";
    requirements.push(
      manifest.tokenConfig.url
        ? `${label} (obtenha em ${manifest.tokenConfig.url})`
        : label
    );
    if (manifest.tokenConfig.helperText) {
      requirements.push(manifest.tokenConfig.helperText);
    }
  }
  if (manifest.authMode === "internal") {
    requirements.push("Configuração interna de runtime (não conectável pelo usuário).");
  }
  return requirements;
}

/**
 * Converte um registro bruto (DB ou API) em entrada de listagem segura.
 * Retorna null para provedor desconhecido, interno ou payload inválido.
 */
export function toConnectorListingEntry(
  raw: unknown,
  opts: {
    now?: Date;
    oauthConfigured?: boolean | null;
    capabilityStatus?: CapabilityStatusMap;
  } = {}
): ConnectorListingEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const provider = typeof obj.provider === "string" ? obj.provider.trim() : "";
  const manifest = getConnectorManifest(provider);
  if (!manifest || manifest.runtimeOnly) return null;

  const statusRaw = typeof obj.status === "string" ? obj.status : "";
  const status: ConnectorStatus = VALID_STATUS.has(statusRaw as ConnectorStatus)
    ? (statusRaw as ConnectorStatus)
    : "error";

  const tokenExpiresAt = safeIsoDate(obj.tokenExpiresAt);
  const lastErrorRaw = typeof obj.lastError === "string" ? obj.lastError.trim() : "";
  const lastError = lastErrorRaw
    ? sanitizeError(lastErrorRaw, "Erro registrado pelo provedor").slice(0, MAX_ERROR)
    : null;

  const { state, reason } = deriveConnectorDisplayState(
    { status, tokenExpiresAt, lastError },
    opts.now ?? new Date()
  );

  const capabilityStatus = opts.capabilityStatus ?? {};
  const capabilities: ConnectorListingCapability[] = manifest.capabilities.map((cap) => {
    const meta = capabilityStatus[`${manifest.provider}.${cap.name}`];
    const enabled = meta ? meta.enabled : false;
    return {
      name: safeText(cap.name, 80),
      description: cap.description ? safeText(cap.description, 300) : undefined,
      kind: "rest_api" as const,
      mode: cap.mode,
      enabled,
      blockedReason: meta?.reason ?? null,
    };
  });

  const id = safeText(obj.id, 120);
  const accountLogin = safeText(obj.accountLogin, MAX_TEXT) || null;
  const accountLabel = safeText(obj.accountLabel, MAX_TEXT) || null;
  const updatedAt = safeIsoDate(obj.updatedAt) ?? new Date().toISOString();

  return {
    id: id || `virtual:${manifest.provider}`,
    provider: manifest.provider,
    displayName: manifest.displayName,
    description: safeText(manifest.description, MAX_DESCRIPTION),
    category: manifest.category,
    authMode: manifest.authMode,
    status,
    displayState: state,
    stateReason: reason,
    serverUrl: safeText(obj.serverUrl, 300) || manifest.defaultServerUrl || null,
    accountLogin,
    accountLabel,
    capabilities,
    scopes: safeStringList(obj.scopes),
    lastError,
    connectedAt: safeIsoDate(obj.connectedAt),
    tokenExpiresAt,
    updatedAt,
    honesty: connectorHonesty(manifest.provider),
    // Só é "requer configuração" quando NENHUMA ferramenta executa; uma
    // capability bloqueada ao lado de outra habilitada não bloqueia o todo.
    requiresConfiguration: capabilities.length === 0 || capabilities.every((c) => !c.enabled),
    credentialRequirements: getCredentialRequirements(manifest),
    oauthConfigured:
      manifest.authMode === "oauth" ? (opts.oauthConfigured ?? null) : null,
  };
}

/** Sanitiza a listagem inteira (descarta entradas inválidas, sem duplicar provedor). */
export function sanitizeConnectorListing(
  rawList: unknown,
  opts: {
    now?: Date;
    oauthConfiguredByProvider?: Record<string, boolean>;
    capabilityStatus?: CapabilityStatusMap;
  } = {}
): ConnectorListingEntry[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: ConnectorListingEntry[] = [];
  for (const raw of rawList) {
    const provider =
      raw && typeof raw === "object" ? (raw as Record<string, unknown>).provider : null;
    const entry = toConnectorListingEntry(raw, {
      now: opts.now,
      oauthConfigured:
        typeof provider === "string" ? (opts.oauthConfiguredByProvider?.[provider] ?? null) : null,
      capabilityStatus: opts.capabilityStatus,
    });
    if (!entry || seen.has(entry.provider)) continue;
    seen.add(entry.provider);
    out.push(entry);
  }
  return out;
}

export function matchesConnectorFilters(
  entry: ConnectorListingEntry,
  filters: ConnectorFilters
): boolean {
  const category = filters.category?.trim();
  if (category && category !== "todas" && entry.category !== category) return false;

  const state = filters.state;
  if (state && state !== "todos" && entry.displayState !== state) return false;

  const query = stripAccents((filters.query ?? "").trim().toLowerCase());
  if (!query) return true;

  const haystack = stripAccents(
    [
      entry.displayName,
      entry.provider,
      entry.description,
      entry.category,
      entry.accountLogin ?? "",
      entry.accountLabel ?? "",
      ...entry.scopes,
      ...entry.capabilities.flatMap((c) => [c.name, c.description ?? ""]),
    ]
      .join(" ")
      .toLowerCase()
  );
  return query.split(/\s+/).every((term) => haystack.includes(term));
}

export function filterConnectorEntries(
  entries: ConnectorListingEntry[],
  filters: ConnectorFilters
): ConnectorListingEntry[] {
  return entries.filter((entry) => matchesConnectorFilters(entry, filters));
}

export function countConnectorEntriesByState(
  entries: ConnectorListingEntry[]
): Record<ConnectorDisplayState, number> {
  const counts: Record<ConnectorDisplayState, number> = {
    connected: 0,
    attention: 0,
    expired: 0,
    disconnected: 0,
  };
  for (const entry of entries) counts[entry.displayState] += 1;
  return counts;
}

/** Categorias presentes na listagem, em ordem estável de exibição. */
export function listConnectorCategories(entries: ConnectorListingEntry[]): string[] {
  const present = new Set(entries.map((e) => e.category));
  const order = Object.keys(CATEGORY_LABEL);
  return [...present].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, "pt-BR");
  });
}

/** Manifestos conectáveis pelo usuário (sem runtimeOnly). */
export function listUserConnectorManifests(): ConnectorManifest[] {
  return Object.values(CONNECTOR_MANIFESTS).filter((m) => !m.runtimeOnly);
}

export function isConnectorProviderId(value: string): value is ConnectorProviderId {
  return Object.prototype.hasOwnProperty.call(CONNECTOR_MANIFESTS, value);
}

export type ConnectorGroup = { category: string; label: string; entries: ConnectorListingEntry[] };

/** Agrupa por categoria na ordem estável de exibição (grupos expansíveis da UI). */
export function groupConnectorEntries(entries: ConnectorListingEntry[]): ConnectorGroup[] {
  return listConnectorCategories(entries).map((category) => ({
    category,
    label: categoryLabel(category),
    entries: entries.filter((e) => e.category === category),
  }));
}
