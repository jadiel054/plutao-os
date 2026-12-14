/**
 * Servidores MCP personalizados (fatia 6, servidor).
 *
 * Registro real (antes o botão só mostrava toast), teste que lista as
 * ferramentas reais e chamada com Write Gate:
 *  - credencial opcional cifrada AES-256-GCM (padrão do cofre), nunca
 *    de volta ao cliente, decifrada só no uso;
 *  - leitura só para ferramenta anotada `readOnlyHint: true`;
 *  - escrita (ou sem anotação) sempre com card humano — capability na
 *    denylist de auto-aprovação, nem modo Total executa sozinho;
 *  - descrição/resultado de ferramenta é conteúdo não confiável,
 *    truncado antes de qualquer exibição/contexto;
 *  - sem a tabela (migration 0053 não aplicada): leitura devolve
 *    `tableExists: false`, escrita devolve erro tipado.
 */
import { and, desc, eq } from "drizzle-orm";
import { customMcpServers } from "@plutao/db";
import { getDb } from "@/lib/db";
import { canEncryptTokens, decryptToken, encryptToken } from "@/lib/connectors/crypto";
import { guardWrite } from "@/lib/connectors/writeGateGuard";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import {
  callCustomMcpToolRaw,
  listCustomMcpTools,
  probeCustomMcpEndpoint,
  resolveCustomMcpEndpoint,
} from "./customClient";
import {
  buildMcpAuthorizationUrl,
  createPkceAndState,
  discoverMcpOAuth,
  exchangeMcpAuthorizationCode,
  hashOAuthState,
  mcpOAuthCallbackUrl,
  mcpOAuthClientMetadataUrl,
  oauthStateMatches,
  refreshMcpOAuthToken,
  registerMcpOAuthClient,
  revokeMcpOAuthToken,
  type OAuthDiscovery,
} from "./customOAuth";
import { getMcpIssuer } from "./tokens";
import {
  capabilityForMcpTool,
  formatMcpToolResult,
  nextStepAfterProbe,
  sanitizeMcpTools,
  MCP_TOOL_CALL_READ,
  MCP_TOOL_CALL_WRITE,
  type CustomMcpOAuthStatus,
  type CustomMcpServerRecord,
  type CustomMcpServersPayload,
  type CustomMcpState,
  type CustomMcpTransport,
} from "./customServersView";

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?custom_mcp_servers"? does not exist/i.test(text);
}

type Row = typeof customMcpServers.$inferSelect;

function iso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

/** Estado OAuth público derivado da linha (sem expor token). */
export function oauthStatusForRow(row: Row, now = new Date()): CustomMcpOAuthStatus {
  const pendingUntil = row.oauthPendingExpiresAt
    ? new Date(row.oauthPendingExpiresAt).getTime()
    : 0;
  if (row.oauthPendingStateHash && pendingUntil > now.getTime()) return "pending";
  const expiresAt = row.oauthTokenExpiresAt
    ? new Date(row.oauthTokenExpiresAt).getTime()
    : null;
  if (row.oauthAccessTokenEncrypted) {
    if (expiresAt === null || expiresAt > now.getTime()) return "authorized";
    return row.oauthRefreshTokenEncrypted ? "authorized" : "expired";
  }
  if (row.oauthRefreshTokenEncrypted) return "authorized";
  if (row.oauthClientId || row.oauthIssuer) return "needs_reauth";
  return "none";
}

/** DTO público: sem segredo (nem cifrado). Exportado p/ teste. */
export function toCustomMcpServerRecord(row: Row): CustomMcpServerRecord {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    transport: (["streamable_http", "sse"].includes(row.transport)
      ? row.transport
      : "unknown") as CustomMcpTransport,
    state: (["connected", "error"].includes(row.state)
      ? row.state
      : "untested") as CustomMcpState,
    hasSecret: Boolean(row.secretEncrypted),
    oauthStatus: oauthStatusForRow(row),
    oauthScope: row.oauthScope,
    oauthTokenExpiresAt: iso(row.oauthTokenExpiresAt),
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
    lastError: row.lastError,
    lastTestedAt: iso(row.lastTestedAt),
    createdAt: iso(row.createdAt) ?? "",
    updatedAt: iso(row.updatedAt) ?? "",
  };
}

export async function listCustomMcpServers(
  userId: string
): Promise<CustomMcpServersPayload> {
  try {
    const rows = await getDb()
      .select()
      .from(customMcpServers)
      .where(eq(customMcpServers.userId, userId))
      .orderBy(desc(customMcpServers.createdAt));
    return { tableExists: true, servers: rows.map(toCustomMcpServerRecord) };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, servers: [] };
    throw error;
  }
}

async function getRow(userId: string, id: string): Promise<Row | null> {
  const rows = await getDb()
    .select()
    .from(customMcpServers)
    .where(and(eq(customMcpServers.id, id), eq(customMcpServers.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export type RegisterResult =
  | { ok: true; server: CustomMcpServerRecord }
  | { ok: false; code: string; message: string };

export async function registerCustomMcpServer(
  userId: string,
  input: { name: string; url: string; secret: string | null }
): Promise<RegisterResult> {
  if (input.secret && !canEncryptTokens()) {
    return {
      ok: false,
      code: "ENCRYPTION_UNAVAILABLE",
      message: "Cifra indisponível no servidor. Nada foi salvo.",
    };
  }
  try {
    const existing = await getDb()
      .select({ id: customMcpServers.id })
      .from(customMcpServers)
      .where(
        and(eq(customMcpServers.userId, userId), eq(customMcpServers.url, input.url))
      )
      .limit(1);
    if (existing[0]) {
      return {
        ok: false,
        code: "ALREADY_REGISTERED",
        message: "Esse servidor já está registrado com essa URL.",
      };
    }
    const inserted = await getDb()
      .insert(customMcpServers)
      .values({
        userId,
        name: input.name,
        url: input.url,
        secretEncrypted: input.secret ? encryptToken(input.secret) : null,
      })
      .returning();
    return { ok: true, server: toCustomMcpServerRecord(inserted[0]!) };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message:
          "Registro de servidores MCP ainda não ativado (migration 0053 não aplicada). Nada foi salvo.",
      };
    }
    throw error;
  }
}

export type RegisterAndConnectResult =
  | {
      ok: true;
      outcome: "connected" | "oauth_redirect" | "needs_credential" | "registered_with_error";
      server: CustomMcpServerRecord;
      completed: string[];
      message: string;
      authorizationUrl?: string;
    }
  | { ok: false; code: string; message: string; field?: "url" };

/**
 * Fluxo completo do registro (correção 2026-12-13, referência Grok):
 * autocompleta o endereço, descobre o endpoint quando só veio o
 * domínio, registra, testa na hora e — se o servidor pede
 * autenticação OAuth — já devolve a URL de autorização para a tela
 * redirecionar sozinha, sem clique em "autenticar".
 */
export async function registerAndConnectCustomMcpServer(
  userId: string,
  input: {
    name: string;
    url: string;
    secret: string | null;
    completed: string[];
    needsPathDiscovery: boolean;
  },
  fetchFn: typeof fetch = fetch
): Promise<RegisterAndConnectResult> {
  const completed = [...input.completed];
  let finalUrl = input.url;
  let probeKind: "connected" | "auth_required" | "not_mcp" | "unreachable";

  if (input.needsPathDiscovery) {
    const resolved = await resolveCustomMcpEndpoint(input.url, input.secret, fetchFn);
    if (!resolved.ok) {
      const paths = resolved.tried
        .map((u) => {
          try {
            return new URL(u).pathname;
          } catch {
            return u;
          }
        })
        .join(", ");
      return {
        ok: false,
        code: "ENDPOINT_NOT_FOUND",
        field: "url",
        // Causa de host nomeada (DNS inexistente, TLS, fora do ar)
        // vem primeiro e sozinha: listar caminhos tentados culparia
        // o caminho por um problema do domínio.
        message: resolved.reason
          ? resolved.lastMessage
          : `Não achei um endpoint MCP nesse domínio (tentei ${paths}). Confira se o domínio é o do servidor MCP ou cole a URL completa que a plataforma te deu. (${resolved.lastMessage})`,
      };
    }
    finalUrl = resolved.url;
    probeKind = resolved.probe.kind;
    const path = new URL(finalUrl).pathname;
    if (path !== "/") completed.push(`achei o endpoint MCP em ${path}`);
  } else {
    const probe = await probeCustomMcpEndpoint(input.url, input.secret, fetchFn);
    probeKind = probe.kind;
  }

  // Registra (ou reaproveita o registro existente da mesma URL para
  // seguir o fluxo em vez de travar num "já registrado").
  let server: CustomMcpServerRecord;
  const registered = await registerCustomMcpServer(userId, {
    name: input.name,
    url: finalUrl,
    secret: input.secret,
  });
  if (registered.ok) {
    server = registered.server;
  } else if (registered.code === "ALREADY_REGISTERED") {
    const rows = await getDb()
      .select()
      .from(customMcpServers)
      .where(and(eq(customMcpServers.userId, userId), eq(customMcpServers.url, finalUrl)))
      .limit(1)
      .catch(() => []);
    if (!rows[0]) return { ok: false, code: registered.code, message: registered.message };
    server = toCustomMcpServerRecord(rows[0]);
    completed.push("esse servidor já estava registrado; segui o fluxo dele");
  } else {
    return { ok: false, code: registered.code, message: registered.message };
  }

  const step = nextStepAfterProbe(probeKind, Boolean(input.secret) || server.hasSecret);
  if (step === "test_and_show_connected") {
    const tested = await testCustomMcpServer(userId, server.id, fetchFn);
    if (tested.ok) {
      return {
        ok: true,
        outcome: "connected",
        server: tested.server,
        completed,
        message: `${server.name} conectado: ${tested.server.tools.length} ferramenta(s) listada(s).`,
      };
    }
    return {
      ok: true,
      outcome: "registered_with_error",
      server: tested.server ?? server,
      completed,
      message: `Registrado, mas o teste falhou: ${tested.message}`,
    };
  }
  if (step === "oauth_redirect") {
    const started = await startCustomMcpOAuth(userId, server.id, {}, fetchFn);
    if (started.ok) {
      return {
        ok: true,
        outcome: "oauth_redirect",
        server,
        completed,
        message: `${server.name} pede autorização na plataforma. Indo para lá…`,
        authorizationUrl: started.authorizationUrl,
      };
    }
    return {
      ok: true,
      outcome: "needs_credential",
      server,
      completed,
      message: `Registrado, mas não consegui iniciar a autorização automática: ${started.message}`,
    };
  }
  if (step === "needs_credential") {
    const tested = await testCustomMcpServer(userId, server.id, fetchFn);
    return {
      ok: true,
      outcome: tested.ok ? "connected" : "needs_credential",
      server: tested.ok ? tested.server : (tested.server ?? server),
      completed,
      message: tested.ok
        ? `${server.name} conectado: ${tested.server.tools.length} ferramenta(s) listada(s).`
        : `Registrado, mas a plataforma recusou a credencial. Confira a credencial deste servidor ou autorize pela plataforma no card dele.`,
    };
  }
  const tested = await testCustomMcpServer(userId, server.id, fetchFn);
  return {
    ok: true,
    outcome: tested.ok ? "connected" : "registered_with_error",
    server: tested.ok ? tested.server : (tested.server ?? server),
    completed,
    message: tested.ok
      ? `${server.name} conectado: ${tested.server.tools.length} ferramenta(s) listada(s).`
      : `Registrado em ${finalUrl}, mas ele não respondeu como MCP agora: ${tested.message}`,
  };
}

export async function deleteCustomMcpServer(
  userId: string,
  id: string
): Promise<{ ok: boolean; message?: string }> {
  try {
    const deleted = await getDb()
      .delete(customMcpServers)
      .where(and(eq(customMcpServers.id, id), eq(customMcpServers.userId, userId)))
      .returning({ id: customMcpServers.id });
    if (!deleted[0]) return { ok: false, message: "Servidor não encontrado." };
    return { ok: true };
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
}

function decryptOrNull(blob: string | null): string | null {
  if (!blob) return null;
  try {
    return decryptToken(blob);
  } catch {
    return null;
  }
}

function secretForUse(row: Row): string | null {
  return decryptOrNull(row.secretEncrypted);
}

type BearerResult =
  | { ok: true; bearer: string | null; row: Row }
  | { ok: false; code: string; message: string };

/**
 * Bearer para a chamada: token OAuth válido (renovando com refresh e
 * rotação quando vencido/perto de vencer) tem precedência; sem OAuth,
 * a credencial manual. Refresh recusado = needs_reauth honesto, nunca
 * chama sem autenticação fingindo que está tudo bem.
 */
async function bearerForUse(
  row: Row,
  fetchFn: typeof fetch,
  forceRefresh = false
): Promise<BearerResult> {
  const access = decryptOrNull(row.oauthAccessTokenEncrypted);
  const refresh = decryptOrNull(row.oauthRefreshTokenEncrypted);
  const expiresAt = row.oauthTokenExpiresAt
    ? new Date(row.oauthTokenExpiresAt).getTime()
    : null;
  const accessUsable =
    access && !forceRefresh && (expiresAt === null || expiresAt > Date.now() + 60_000);
  if (accessUsable) return { ok: true, bearer: access, row };

  if (refresh && row.oauthTokenEndpoint && row.oauthClientId) {
    const renewed = await refreshMcpOAuthToken(
      {
        tokenEndpoint: row.oauthTokenEndpoint,
        refreshToken: refresh,
        resource: row.oauthResource,
        clientId: row.oauthClientId,
        clientSecret: decryptOrNull(row.oauthClientSecretEncrypted),
        tokenAuthMethod: row.oauthTokenAuthMethod,
      },
      fetchFn
    );
    if (!renewed.ok) {
      const now = new Date();
      await getDb()
        .update(customMcpServers)
        .set({
          oauthAccessTokenEncrypted: null,
          oauthRefreshTokenEncrypted: null,
          oauthTokenExpiresAt: null,
          state: "error",
          lastError: `Autorização OAuth expirou e a renovação foi recusada. Toque em "Autorizar com a plataforma" de novo. (${renewed.message})`,
          updatedAt: now,
        })
        .where(eq(customMcpServers.id, row.id))
        .catch(() => null);
      return {
        ok: false,
        code: "OAUTH_NEEDS_REAUTH",
        message:
          'A autorização OAuth expirou e a plataforma recusou a renovação. Toque em "Autorizar com a plataforma" de novo.',
      };
    }
    const now = new Date();
    const updated = await getDb()
      .update(customMcpServers)
      .set({
        oauthAccessTokenEncrypted: encryptToken(renewed.tokens.accessToken),
        // Rotação: refresh novo substitui; sem refresh novo, mantém o atual.
        oauthRefreshTokenEncrypted: renewed.tokens.refreshToken
          ? encryptToken(renewed.tokens.refreshToken)
          : row.oauthRefreshTokenEncrypted,
        oauthTokenExpiresAt: renewed.tokens.expiresAt,
        oauthScope: renewed.tokens.scope ?? row.oauthScope,
        updatedAt: now,
      })
      .where(eq(customMcpServers.id, row.id))
      .returning();
    return {
      ok: true,
      bearer: renewed.tokens.accessToken,
      row: updated[0] ?? row,
    };
  }

  if (access && expiresAt !== null && expiresAt <= Date.now()) {
    return {
      ok: false,
      code: "OAUTH_EXPIRED",
      message:
        'O token OAuth venceu e não há refresh token. Toque em "Autorizar com a plataforma" de novo.',
    };
  }
  return { ok: true, bearer: secretForUse(row), row };
}

export type TestResult =
  | { ok: true; server: CustomMcpServerRecord }
  | { ok: false; code: string; message: string; server?: CustomMcpServerRecord };

/** Testa de verdade: conecta, lista ferramentas e grava estado real. */
export async function testCustomMcpServer(
  userId: string,
  id: string,
  fetchFn: typeof fetch = fetch
): Promise<TestResult> {
  let row: Row | null;
  try {
    row = await getRow(userId, id);
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, code: "TABLE_MISSING", message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
  if (!row) return { ok: false, code: "NOT_FOUND", message: "Servidor não encontrado." };

  const bearer = await bearerForUse(row, fetchFn);
  if (!bearer.ok) {
    return { ok: false, code: bearer.code, message: bearer.message, server: toCustomMcpServerRecord(row) };
  }
  let listed = await listCustomMcpTools(row.url, bearer.bearer, fetchFn);
  // 401 com OAuth renovável: força uma renovação e tenta uma vez só.
  if (!listed.ok && /401\/403/.test(listed.message) && row.oauthRefreshTokenEncrypted) {
    const renewed = await bearerForUse(bearer.row, fetchFn, true);
    if (renewed.ok) listed = await listCustomMcpTools(row.url, renewed.bearer, fetchFn);
  }
  const now = new Date();
  if (!listed.ok) {
    const updated = await getDb()
      .update(customMcpServers)
      .set({ state: "error", lastError: listed.message, lastTestedAt: now, updatedAt: now })
      .where(eq(customMcpServers.id, id))
      .returning();
    return {
      ok: false,
      code: listed.code,
      message: listed.message,
      server: updated[0] ? toCustomMcpServerRecord(updated[0]) : undefined,
    };
  }
  const updated = await getDb()
    .update(customMcpServers)
    .set({
      state: "connected",
      transport: listed.transport,
      tools: listed.tools,
      lastError: null,
      lastTestedAt: now,
      updatedAt: now,
    })
    .where(eq(customMcpServers.id, id))
    .returning();
  return { ok: true, server: toCustomMcpServerRecord(updated[0]!) };
}

export type CallResult =
  | { ok: true; output: string }
  | { ok: false; code: string; message: string; gateId?: string };

/**
 * Chama ferramenta do servidor registrado.
 * Leitura anotada executa direto; escrita passa pelo Write Gate e só
 * executa com `gateId` aprovado (a rota de gates chama de volta aqui
 * com o payload persistido). Sem gate aprovado, devolve GATE_PENDING.
 */
export async function callCustomMcpTool(opts: {
  userId: string;
  serverId: string;
  toolName: string;
  args?: Record<string, unknown>;
  gateId?: string | null;
  missionId?: string | null;
  fetchFn?: typeof fetch;
}): Promise<CallResult> {
  let row: Row | null;
  try {
    row = await getRow(opts.userId, opts.serverId);
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, code: "TABLE_MISSING", message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
  if (!row) return { ok: false, code: "NOT_FOUND", message: "Servidor MCP não encontrado." };

  const tools = toCustomMcpServerRecord(row).tools;
  const capability = capabilityForMcpTool(tools, opts.toolName);
  const args = opts.args ?? {};

  if (capability === MCP_TOOL_CALL_WRITE) {
    const guard = await guardWrite({
      userId: opts.userId,
      provider: "mcp",
      capability: MCP_TOOL_CALL_WRITE,
      target: `${row.name} · ${opts.toolName}`,
      summary: `Chamar a ferramenta "${opts.toolName}" do servidor MCP "${row.name}" (${row.url})`,
      payload: { serverId: row.id, serverName: row.name, toolName: opts.toolName, args },
      contentPreview: JSON.stringify(args).slice(0, 500),
      missionId: opts.missionId ?? null,
      gateId: opts.gateId ?? null,
    });
    if (guard.kind === "refused") {
      return { ok: false, code: guard.code, message: guard.error };
    }
    if (guard.kind === "gate_pending") {
      return {
        ok: false,
        code: "GATE_PENDING",
        message: guard.output,
        gateId: guard.gateId,
      };
    }
    const bearer = await bearerForUse(row, opts.fetchFn ?? fetch);
    if (!bearer.ok) {
      await guard.finalize({ ok: false, output: null, error: bearer.message });
      return { ok: false, code: bearer.code, message: bearer.message };
    }
    const called = await callCustomMcpToolRaw(
      row.url,
      bearer.bearer,
      opts.toolName,
      args,
      opts.fetchFn
    );
    const output = called.ok ? formatMcpToolResult(called.result) : called.message;
    await guard.finalize({ ok: called.ok, output: called.ok ? output : null, error: called.ok ? null : output });
    return called.ok
      ? { ok: true, output }
      : { ok: false, code: called.code, message: called.message };
  }

  // Leitura anotada pelo servidor.
  void MCP_TOOL_CALL_READ;
  const bearer = await bearerForUse(row, opts.fetchFn ?? fetch);
  if (!bearer.ok) return { ok: false, code: bearer.code, message: bearer.message };
  const called = await callCustomMcpToolRaw(
    row.url,
    bearer.bearer,
    opts.toolName,
    args,
    opts.fetchFn
  );
  return called.ok
    ? { ok: true, output: formatMcpToolResult(called.result) }
    : { ok: false, code: called.code, message: called.message };
}

export type OAuthStartResult =
  | { ok: true; authorizationUrl: string }
  | { ok: false; code: string; message: string };

/**
 * Inicia o OAuth com a plataforma: descoberta → identidade do cliente
 * (manual → CIMD → registro dinâmico) → PKCE/state gravados (verifier
 * cifrado, state só o hash, 10 min) → URL de consentimento.
 */
export async function startCustomMcpOAuth(
  userId: string,
  id: string,
  input: { clientId?: string | null; clientSecret?: string | null },
  fetchFn: typeof fetch = fetch
): Promise<OAuthStartResult> {
  if (!canEncryptTokens()) {
    return {
      ok: false,
      code: "ENCRYPTION_UNAVAILABLE",
      message: "Cifra indisponível no servidor. Nada foi iniciado.",
    };
  }
  let row: Row | null;
  try {
    row = await getRow(userId, id);
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, code: "TABLE_MISSING", message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
  if (!row) return { ok: false, code: "NOT_FOUND", message: "Servidor não encontrado." };

  const discovered = await discoverMcpOAuth(row.url, fetchFn);
  if (!discovered.ok) return discovered;
  const discovery: OAuthDiscovery = discovered.discovery;
  const appUrl = getMcpIssuer();
  const redirectUri = mcpOAuthCallbackUrl(appUrl);

  const manualClientId = input.clientId?.trim() || null;
  let clientId: string;
  let clientSecret: string | null = null;
  let tokenAuthMethod: string;
  if (manualClientId) {
    clientId = manualClientId;
    clientSecret = input.clientSecret?.trim() || null;
    tokenAuthMethod = clientSecret
      ? discovery.tokenAuthMethods.includes("client_secret_post") &&
        !discovery.tokenAuthMethods.includes("client_secret_basic")
        ? "client_secret_post"
        : "client_secret_basic"
      : "none";
  } else if (discovery.cimdSupported) {
    clientId = mcpOAuthClientMetadataUrl(appUrl);
    tokenAuthMethod = "none";
  } else if (
    row.oauthClientId &&
    row.oauthIssuer === discovery.issuer &&
    row.oauthClientId !== mcpOAuthClientMetadataUrl(appUrl)
  ) {
    // Reaproveita o registro dinâmico anterior do mesmo emissor.
    clientId = row.oauthClientId;
    clientSecret = decryptOrNull(row.oauthClientSecretEncrypted);
    tokenAuthMethod = row.oauthTokenAuthMethod ?? (clientSecret ? "client_secret_basic" : "none");
  } else {
    const registered = await registerMcpOAuthClient(discovery, redirectUri, fetchFn);
    if (!registered.ok) return registered;
    clientId = registered.clientId;
    clientSecret = registered.clientSecret;
    tokenAuthMethod = registered.tokenAuthMethod;
  }

  const { codeVerifier, codeChallenge, state, stateHash } = createPkceAndState();
  const now = new Date();
  await getDb()
    .update(customMcpServers)
    .set({
      oauthIssuer: discovery.issuer,
      oauthAuthorizationEndpoint: discovery.authorizationEndpoint,
      oauthTokenEndpoint: discovery.tokenEndpoint,
      oauthRevocationEndpoint: discovery.revocationEndpoint,
      oauthRegistrationEndpoint: discovery.registrationEndpoint,
      oauthResource: discovery.resource,
      oauthScope: discovery.scope,
      oauthClientId: clientId,
      oauthClientSecretEncrypted: clientSecret ? encryptToken(clientSecret) : null,
      oauthTokenAuthMethod: tokenAuthMethod,
      oauthPendingStateHash: stateHash,
      oauthCodeVerifierEncrypted: encryptToken(codeVerifier),
      oauthPendingExpiresAt: new Date(now.getTime() + 10 * 60_000),
      updatedAt: now,
    })
    .where(and(eq(customMcpServers.id, id), eq(customMcpServers.userId, userId)));

  return {
    ok: true,
    authorizationUrl: buildMcpAuthorizationUrl({
      discovery,
      clientId,
      redirectUri,
      state,
      codeChallenge,
    }),
  };
}

export type OAuthCallbackResult =
  | { ok: true; serverName: string; serverId: string }
  | { ok: false; code: string; message: string };

/**
 * Callback da plataforma: acha o servidor pelo hash do state (só do
 * usuário logado), confere validade, troca o código com o verifier
 * cifrado e grava os tokens cifrados. Pendência é limpa sempre.
 */
export async function completeCustomMcpOAuth(
  userId: string,
  input: { code: string | null; state: string | null; error: string | null; iss?: string | null },
  fetchFn: typeof fetch = fetch
): Promise<OAuthCallbackResult> {
  if (input.error) {
    return {
      ok: false,
      code: "OAUTH_DENIED",
      message: `A plataforma devolveu erro na autorização (${input.error.slice(0, 80)}). Nada foi conectado.`,
    };
  }
  if (!input.code || !input.state) {
    return { ok: false, code: "OAUTH_BAD_CALLBACK", message: "Retorno da plataforma sem código/state. Nada foi conectado." };
  }
  let rows: Row[];
  try {
    rows = await getDb()
      .select()
      .from(customMcpServers)
      .where(
        and(
          eq(customMcpServers.userId, userId),
          eq(customMcpServers.oauthPendingStateHash, hashOAuthState(input.state))
        )
      )
      .limit(1);
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, code: "TABLE_MISSING", message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
  const row = rows[0];
  if (!row || !oauthStateMatches(input.state, row.oauthPendingStateHash)) {
    return {
      ok: false,
      code: "OAUTH_STATE_MISMATCH",
      message: "O retorno não corresponde a nenhuma autorização iniciada por você. Nada foi conectado.",
    };
  }
  const clearPending = async (extra: Partial<Row> = {}) => {
    const now = new Date();
    await getDb()
      .update(customMcpServers)
      .set({
        oauthPendingStateHash: null,
        oauthCodeVerifierEncrypted: null,
        oauthPendingExpiresAt: null,
        updatedAt: now,
        ...extra,
      })
      .where(eq(customMcpServers.id, row.id));
  };
  // RFC 9207: se a plataforma mandou `iss`, precisa ser o emissor descoberto.
  if (input.iss && row.oauthIssuer && input.iss.replace(/\/$/, "") !== row.oauthIssuer.replace(/\/$/, "")) {
    return {
      ok: false,
      code: "OAUTH_ISS_MISMATCH",
      message: "O retorno veio de um emissor diferente do descoberto. Nada foi conectado.",
    };
  }
  const pendingUntil = row.oauthPendingExpiresAt
    ? new Date(row.oauthPendingExpiresAt).getTime()
    : 0;
  if (pendingUntil <= Date.now()) {
    await clearPending();
    return {
      ok: false,
      code: "OAUTH_PENDING_EXPIRED",
      message: 'A autorização demorou demais e expirou. Toque em "Autorizar com a plataforma" de novo.',
    };
  }
  const codeVerifier = decryptOrNull(row.oauthCodeVerifierEncrypted);
  if (!codeVerifier || !row.oauthTokenEndpoint || !row.oauthClientId) {
    await clearPending();
    return { ok: false, code: "OAUTH_INCOMPLETE", message: "Autorização incompleta no servidor. Comece de novo." };
  }
  const exchanged = await exchangeMcpAuthorizationCode(
    {
      tokenEndpoint: row.oauthTokenEndpoint,
      code: input.code,
      redirectUri: mcpOAuthCallbackUrl(getMcpIssuer()),
      codeVerifier,
      resource: row.oauthResource,
      clientId: row.oauthClientId,
      clientSecret: decryptOrNull(row.oauthClientSecretEncrypted),
      tokenAuthMethod: row.oauthTokenAuthMethod,
    },
    fetchFn
  );
  if (!exchanged.ok) {
    await clearPending({ state: "error", lastError: exchanged.message });
    return exchanged;
  }
  await clearPending({
    oauthAccessTokenEncrypted: encryptToken(exchanged.tokens.accessToken),
    oauthRefreshTokenEncrypted: exchanged.tokens.refreshToken
      ? encryptToken(exchanged.tokens.refreshToken)
      : null,
    oauthTokenExpiresAt: exchanged.tokens.expiresAt,
    oauthScope: exchanged.tokens.scope ?? row.oauthScope,
    lastError: null,
  });
  return { ok: true, serverName: row.name, serverId: row.id };
}

/**
 * Desconectar OAuth: revoga na plataforma (best-effort) e limpa os
 * tokens locais. O registro do servidor e a credencial manual ficam.
 */
export async function disconnectCustomMcpOAuth(
  userId: string,
  id: string,
  fetchFn: typeof fetch = fetch
): Promise<{ ok: boolean; message?: string; revoked?: boolean }> {
  let row: Row | null;
  try {
    row = await getRow(userId, id);
  } catch (error) {
    if (isMissingTableError(error)) {
      return { ok: false, message: "Registro ainda não ativado (migration 0053)." };
    }
    throw error;
  }
  if (!row) return { ok: false, message: "Servidor não encontrado." };

  let revoked = false;
  const tokenToRevoke =
    decryptOrNull(row.oauthRefreshTokenEncrypted) ??
    decryptOrNull(row.oauthAccessTokenEncrypted);
  if (row.oauthRevocationEndpoint && tokenToRevoke && row.oauthClientId) {
    revoked = await revokeMcpOAuthToken(
      {
        revocationEndpoint: row.oauthRevocationEndpoint,
        token: tokenToRevoke,
        clientId: row.oauthClientId,
        clientSecret: decryptOrNull(row.oauthClientSecretEncrypted),
        tokenAuthMethod: row.oauthTokenAuthMethod,
      },
      fetchFn
    );
  }
  const now = new Date();
  await getDb()
    .update(customMcpServers)
    .set({
      oauthAccessTokenEncrypted: null,
      oauthRefreshTokenEncrypted: null,
      oauthTokenExpiresAt: null,
      oauthPendingStateHash: null,
      oauthCodeVerifierEncrypted: null,
      oauthPendingExpiresAt: null,
      updatedAt: now,
    })
    .where(and(eq(customMcpServers.id, id), eq(customMcpServers.userId, userId)));
  return { ok: true, revoked };
}
