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
  | { ok: true; input: { name: string; url: string; secret: string | null } }
  | { ok: false; message: string };

/**
 * Valida nome + URL do registro. URL: https pública obrigatória, sem
 * credencial embutida, sem endereço interno/privado (egress guard
 * existente — mesma trava da navegação do Computador).
 */
export function validateCustomMcpServerInput(raw: unknown): ValidateResult {
  const body = (raw ?? {}) as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const urlRaw = typeof body.url === "string" ? body.url.trim() : "";
  const secret =
    typeof body.secret === "string" && body.secret.trim() ? body.secret.trim() : null;

  if (!name) return { ok: false, message: "Dê um nome ao servidor (ex.: Tabsus)." };
  if (name.length > MAX_NAME) return { ok: false, message: `Nome muito longo (máx. ${MAX_NAME}).` };
  if (!urlRaw) return { ok: false, message: "Informe a URL do servidor MCP." };
  if (urlRaw.length > MAX_URL) return { ok: false, message: "URL muito longa." };
  if (secret && secret.length > MAX_SECRET) {
    return { ok: false, message: "Credencial muito longa." };
  }
  if (!/^https:\/\//i.test(urlRaw)) {
    return {
      ok: false,
      message: "A URL precisa ser https:// — servidor MCP sem TLS não é aceito.",
    };
  }
  const guarded = assertPublicHttpUrl(urlRaw);
  if (!guarded.ok) {
    return {
      ok: false,
      message: `URL recusada: ${guarded.reason}. Use um endereço público https.`,
    };
  }
  return { ok: true, input: { name, url: guarded.url, secret } };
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
