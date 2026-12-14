/**
 * MCP personalizado (fatia 6) — camada pura, client-safe.
 *
 * Validação do registro, classificação de ferramenta e DTO público.
 * Servidor MCP é código de terceiro: descrição de ferramenta é
 * conteúdo NÃO confiável — exibida como dado truncado, nunca vira
 * instrução do sistema nem do agente.
 */
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";

export type CustomMcpTransport = "streamable_http" | "sse" | "unknown";
export type CustomMcpState = "untested" | "connected" | "error";

export type CustomMcpTool = {
  name: string;
  /** Descrição do servidor (não confiável), truncada. */
  description: string;
  /** true só com annotations.readOnlyHint === true; senão escrita. */
  readOnly: boolean;
};

/**
 * Estado OAuth público (sem token): `none` nunca configurou,
 * `pending` aguardando retorno da plataforma, `authorized` com token
 * válido ou renovável, `expired` token vencido sem refresh,
 * `needs_reauth` cliente conhecido mas sem token utilizável.
 */
export type CustomMcpOAuthStatus =
  | "none"
  | "pending"
  | "authorized"
  | "expired"
  | "needs_reauth";

export type CustomMcpServerRecord = {
  id: string;
  name: string;
  url: string;
  transport: CustomMcpTransport;
  state: CustomMcpState;
  hasSecret: boolean;
  oauthStatus: CustomMcpOAuthStatus;
  oauthScope: string | null;
  oauthTokenExpiresAt: string | null;
  tools: CustomMcpTool[];
  lastError: string | null;
  lastTestedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CustomMcpServersPayload = {
  tableExists: boolean;
  servers: CustomMcpServerRecord[];
};

export const MCP_TOOL_CALL_WRITE = "tool_call_write";
export const MCP_TOOL_CALL_READ = "tool_call_read";
export const MCP_TOOLS_LIST = "tools_list";

const MAX_NAME = 80;
const MAX_URL = 500;
const MAX_SECRET = 2000;
export const MAX_MCP_TOOLS = 200;
export const MAX_TOOL_DESCRIPTION = 500;
export const MAX_TOOL_RESULT_CHARS = 20_000;

export type CustomMcpServerInput = {
  name: string;
  url: string;
  secret?: string | null;
};

export type ValidateResult =
  | {
      ok: true;
      input: {
        name: string;
        url: string;
        secret: string | null;
        /** O que o sistema completou sozinho (feedback ao usuário). */
        completed: string[];
        /** true quando só veio o domínio: descobrir o endpoint MCP. */
        needsPathDiscovery: boolean;
      };
    }
  | { ok: false; message: string; field: "name" | "url" | "secret" };

export type NormalizeMcpUrlResult =
  | { ok: true; url: string; completed: string[]; needsPathDiscovery: boolean }
  | { ok: false; message: string };

/**
 * Autocompletar profissional (correção 2026-12-13): o usuário pode
 * digitar só o domínio ("mcp.csx.app") que o sistema completa o
 * esquema https e depois descobre o endpoint — sem erro. http:// é
 * promovido para https://. Esquema estranho, credencial embutida e
 * endereço interno/privado seguem recusados pelo egress guard.
 */
export function normalizeMcpUrlInput(rawUrl: string): NormalizeMcpUrlResult {
  const completed: string[] = [];
  let value = rawUrl.trim().replace(/\s+/g, "");
  if (!value) {
    return { ok: false, message: "Informe o domínio ou a URL do servidor MCP (ex.: mcp.csx.app)." };
  }
  if (value.length > MAX_URL) return { ok: false, message: "URL muito longa." };

  if (value.startsWith("//")) {
    value = `https:${value}`;
    completed.push("completei o esquema https://");
  } else if (/^http:\/\//i.test(value)) {
    value = `https://${value.slice("http://".length)}`;
    completed.push("troquei http:// por https:// (conexão segura)");
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    // Só domínio (com ou sem caminho): completa o esquema.
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
      return {
        ok: false,
        message: "Esquema não aceito. Digite só o domínio (ex.: mcp.csx.app) ou a URL https completa.",
      };
    }
    value = `https://${value}`;
    completed.push("completei o esquema https://");
  } else if (!/^https:\/\//i.test(value)) {
    return {
      ok: false,
      message: "Esquema não aceito. Digite só o domínio (ex.: mcp.csx.app) ou a URL https completa.",
    };
  }

  const guarded = assertPublicHttpUrl(value);
  if (!guarded.ok) {
    return {
      ok: false,
      message: `Endereço recusado: ${guarded.reason}. Use um domínio público (ex.: mcp.csx.app).`,
    };
  }
  let pathname = "/";
  try {
    pathname = new URL(guarded.url).pathname;
  } catch {
    return { ok: false, message: "Não reconheci esse endereço. Confira o domínio e tente de novo." };
  }
  return {
    ok: true,
    url: guarded.url,
    completed,
    needsPathDiscovery: pathname === "/" || pathname === "",
  };
}

/**
 * Caminhos candidatos quando só veio o domínio, na ordem de sondagem.
 * Cada candidato passa pelo egress guard antes de qualquer chamada.
 */
export function mcpEndpointCandidates(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [url];
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") return [url];
  const paths = ["/mcp", "/datasus/mcp", "/sse", "/mcp/sse", "/"];
  return paths.map((path) => `${parsed.origin}${path}`);
}

/**
 * Valida nome + endereço do registro. O endereço pode ser só o
 * domínio: normaliza/autocompleta e marca se precisa descobrir o
 * endpoint. Erro carrega o campo para a tela mostrar inline.
 */
export function validateCustomMcpServerInput(raw: unknown): ValidateResult {
  const body = (raw ?? {}) as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const urlRaw = typeof body.url === "string" ? body.url.trim() : "";
  const secret =
    typeof body.secret === "string" && body.secret.trim() ? body.secret.trim() : null;

  if (!name) return { ok: false, message: "Dê um nome ao servidor (ex.: Tabsus).", field: "name" };
  if (name.length > MAX_NAME) {
    return { ok: false, message: `Nome muito longo (máx. ${MAX_NAME}).`, field: "name" };
  }
  if (secret && secret.length > MAX_SECRET) {
    return { ok: false, message: "Credencial muito longa.", field: "secret" };
  }
  const normalized = normalizeMcpUrlInput(urlRaw);
  if (!normalized.ok) return { ok: false, message: normalized.message, field: "url" };
  return {
    ok: true,
    input: {
      name,
      url: normalized.url,
      secret,
      completed: normalized.completed,
      needsPathDiscovery: normalized.needsPathDiscovery,
    },
  };
}

/** Próximo passo do fluxo após sondar o endpoint (decisão pura). */
export type McpProbeKind = "connected" | "auth_required" | "not_mcp" | "unreachable";
export type McpNextStep =
  | "test_and_show_connected"
  | "oauth_redirect"
  | "needs_credential"
  | "registered_with_error";

export function nextStepAfterProbe(kind: McpProbeKind, hasSecret: boolean): McpNextStep {
  if (kind === "connected") return "test_and_show_connected";
  if (kind === "auth_required") return hasSecret ? "needs_credential" : "oauth_redirect";
  return "registered_with_error";
}

/**
 * Modelo puro do card de conectado (retorno do fluxo), no padrão que
 * o Jadiel aprovou na referência do Grok (2026-12-13): ícone do
 * serviço, "{Nome} está conectado", "Agora você pode usá-lo no chat
 * com o Plutão", botão principal para conversar e secundário para
 * conectar mais aplicativos.
 */
export function connectedCardModel(server: CustomMcpServerRecord): {
  title: string;
  subtitle: string;
  detail: string;
  iconInitial: string;
  faviconUrl: string | null;
  toolNames: string[];
  toolCount: number;
  primaryLabel: string;
  primaryHref: string;
  secondaryLabel: string;
} {
  const count = server.tools.length;
  let faviconUrl: string | null = null;
  try {
    faviconUrl = `${new URL(server.url).origin}/favicon.ico`;
  } catch {
    faviconUrl = null;
  }
  return {
    title: `${server.name} está conectado`,
    subtitle: "Agora você pode usá-lo no chat com o Plutão",
    detail:
      count > 0
        ? `${count} ferramenta(s) reconhecida(s) neste servidor`
        : "Servidor reconhecido e autorizado",
    iconInitial: (server.name.trim()[0] ?? "M").toUpperCase(),
    faviconUrl,
    toolNames: server.tools.slice(0, 6).map((t) => t.name),
    toolCount: count,
    primaryLabel: "Converse com o Plutão",
    primaryHref: "/chat?new=1",
    secondaryLabel: "Conecte mais aplicativos",
  };
}

/** Ferramenta crua do servidor → forma segura e limitada. */
export function sanitizeMcpTool(raw: unknown): CustomMcpTool | null {
  if (!raw || typeof raw !== "object") return null;
  const tool = raw as Record<string, unknown>;
  const name = typeof tool.name === "string" ? tool.name.trim() : "";
  if (!name || name.length > 200) return null;
  const description =
    typeof tool.description === "string"
      ? tool.description.slice(0, MAX_TOOL_DESCRIPTION)
      : "";
  const annotations =
    tool.annotations && typeof tool.annotations === "object"
      ? (tool.annotations as Record<string, unknown>)
      : {};
  return { name, description, readOnly: annotations.readOnlyHint === true };
}

export function sanitizeMcpTools(raw: unknown): CustomMcpTool[] {
  if (!Array.isArray(raw)) return [];
  const tools: CustomMcpTool[] = [];
  for (const item of raw.slice(0, MAX_MCP_TOOLS)) {
    const tool = sanitizeMcpTool(item);
    if (tool) tools.push(tool);
  }
  return tools;
}

/**
 * Capability da chamada: leitura só com readOnlyHint explícito.
 * Ferramenta desconhecida ou sem anotação = escrita (fail-closed).
 */
export function capabilityForMcpTool(
  tools: CustomMcpTool[],
  toolName: string
): typeof MCP_TOOL_CALL_READ | typeof MCP_TOOL_CALL_WRITE {
  const tool = tools.find((t) => t.name === toolName);
  return tool?.readOnly ? MCP_TOOL_CALL_READ : MCP_TOOL_CALL_WRITE;
}

/** Resultado da ferramenta → texto limitado para exibição/contexto. */
export function formatMcpToolResult(result: unknown): string {
  if (!result || typeof result !== "object") return String(result ?? "");
  const record = result as Record<string, unknown>;
  const content = Array.isArray(record.content) ? record.content : [];
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const part = item as Record<string, unknown>;
    if (part.type === "text" && typeof part.text === "string") {
      parts.push(part.text);
    } else if (typeof part.type === "string") {
      parts.push(`[${part.type} omitido]`);
    }
  }
  if (parts.length === 0 && record.structuredContent !== undefined) {
    try {
      parts.push(JSON.stringify(record.structuredContent));
    } catch {
      /* ignora */
    }
  }
  const text = parts.join("\n").trim();
  const bounded =
    text.length > MAX_TOOL_RESULT_CHARS
      ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n… [resultado truncado]`
      : text;
  return record.isError === true
    ? `A ferramenta devolveu erro: ${bounded || "(sem detalhe)"}`
    : bounded || "(sem conteúdo)";
}

/** Parser defensivo do payload da API (cliente). */
export function parseCustomMcpServersPayload(raw: unknown): CustomMcpServersPayload {
  const body = (raw ?? {}) as Record<string, unknown>;
  const serversRaw = Array.isArray(body.servers) ? body.servers : [];
  const servers: CustomMcpServerRecord[] = [];
  for (const item of serversRaw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (
      "secretEncrypted" in row ||
      "secret" in row ||
      "oauthAccessTokenEncrypted" in row ||
      "oauthRefreshTokenEncrypted" in row ||
      "oauthClientSecretEncrypted" in row ||
      "oauthCodeVerifierEncrypted" in row
    ) {
      continue;
    }
    if (typeof row.id !== "string" || typeof row.name !== "string" || typeof row.url !== "string") {
      continue;
    }
    servers.push({
      id: row.id,
      name: row.name,
      url: row.url,
      transport:
        row.transport === "streamable_http" || row.transport === "sse"
          ? row.transport
          : "unknown",
      state:
        row.state === "connected" || row.state === "error" ? row.state : "untested",
      hasSecret: row.hasSecret === true,
      oauthStatus: (["pending", "authorized", "expired", "needs_reauth"].includes(
        String(row.oauthStatus)
      )
        ? row.oauthStatus
        : "none") as CustomMcpOAuthStatus,
      oauthScope: typeof row.oauthScope === "string" ? row.oauthScope : null,
      oauthTokenExpiresAt:
        typeof row.oauthTokenExpiresAt === "string" ? row.oauthTokenExpiresAt : null,
      tools: sanitizeMcpTools(
        (Array.isArray(row.tools) ? row.tools : []).map((t) => {
          const tool = (t ?? {}) as Record<string, unknown>;
          return {
            name: tool.name,
            description: tool.description,
            annotations: { readOnlyHint: tool.readOnly === true },
          };
        })
      ),
      lastError: typeof row.lastError === "string" ? row.lastError : null,
      lastTestedAt: typeof row.lastTestedAt === "string" ? row.lastTestedAt : null,
      createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
    });
  }
  return { tableExists: body.tableExists === true, servers };
}
