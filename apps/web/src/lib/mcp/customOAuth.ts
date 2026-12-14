/**
 * OAuth 2.1 de CLIENTE MCP (fatia 6, extensão — decisão 2026-12-13).
 *
 * O Plutão como cliente de um servidor MCP de terceiro que exige
 * autenticação na plataforma:
 *  1. Descoberta: sonda o endpoint (401 + WWW-Authenticate
 *     `resource_metadata`, RFC 9728) e cai para os well-known do
 *     Protected Resource Metadata; dele sai o authorization server e
 *     o metadata RFC 8414 (com fallback OpenID Configuration).
 *  2. Identidade do cliente, nesta ordem: client_id manual informado
 *     pelo usuário → CIMD (documento público do Plutão) quando o AS
 *     anuncia `client_id_metadata_document_supported` → registro
 *     dinâmico RFC 7591 quando há `registration_endpoint`.
 *  3. Authorization code + PKCE S256 + state; redirect URI fixa do
 *     Plutão; callback valida state (hash) e troca o código.
 *  4. Access/refresh cifrados no banco (serviço), renovação com
 *     rotação quando a plataforma devolve refresh novo, revogação
 *     RFC 7009 no desconectar.
 *
 * Segurança: toda URL descoberta passa pelo egress guard e precisa
 * ser https pública; redirect de fetch recusado; timeout e teto de
 * bytes; token nunca aparece em erro/log/DTO.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";
import { describeMcpFetchFailure } from "./customClient";

const TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 256 * 1024;

export type OAuthDiscovery = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  registrationEndpoint: string | null;
  resource: string;
  scope: string | null;
  cimdSupported: boolean;
  tokenAuthMethods: string[];
};

export type OAuthClientError = { ok: false; code: string; message: string };
export type OAuthDiscoveryResult =
  | { ok: true; discovery: OAuthDiscovery }
  | OAuthClientError;

export type OAuthTokens = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scope: string | null;
};

export type OAuthTokenResult = { ok: true; tokens: OAuthTokens } | OAuthClientError;

type FetchFn = typeof fetch;

/** Redirect URI fixa do Plutão — a mesma no CIMD, no DCR e no callback. */
export function mcpOAuthCallbackUrl(appUrl: string): string {
  return `${appUrl.replace(/\/$/, "")}/api/mcp-servers/oauth/callback`;
}

/** client_id CIMD do Plutão (documento público servido pelo app). */
export function mcpOAuthClientMetadataUrl(appUrl: string): string {
  return `${appUrl.replace(/\/$/, "")}/.well-known/oauth-client.json`;
}

function guardHttps(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const value = raw.trim();
  if (!/^https:\/\//i.test(value)) return null;
  const guarded = assertPublicHttpUrl(value);
  return guarded.ok ? guarded.url : null;
}

/** Host para nomear a causa de uma falha de rede (DNS, TLS, …). */
function hostOf(url: string | null): string {
  try {
    return url ? new URL(url).host : "a plataforma";
  } catch {
    return "a plataforma";
  }
}

async function fetchJson(
  url: string,
  fetchFn: FetchFn,
  init?: RequestInit
): Promise<{ status: number; json: Record<string, unknown> | null; headers: Headers }> {
  const res = await fetchFn(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (text.length > MAX_BODY_BYTES) throw new Error("resposta grande demais");
  let json: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      json = parsed as Record<string, unknown>;
    }
  } catch {
    json = null;
  }
  return { status: res.status, json, headers: res.headers };
}

/** Extrai `resource_metadata` e `scope` de um WWW-Authenticate. */
export function parseWwwAuthenticate(header: string | null): {
  resourceMetadata: string | null;
  scope: string | null;
} {
  if (!header) return { resourceMetadata: null, scope: null };
  const grab = (key: string) => {
    const match = new RegExp(`${key}="([^"]+)"`, "i").exec(header);
    return match?.[1]?.trim() || null;
  };
  return { resourceMetadata: grab("resource_metadata"), scope: grab("scope") };
}

function wellKnownCandidates(serverUrl: string): string[] {
  const url = new URL(serverUrl);
  const path = url.pathname.replace(/\/$/, "");
  const candidates = [
    `${url.origin}/.well-known/oauth-protected-resource${path}`,
    `${url.origin}/.well-known/oauth-protected-resource`,
  ];
  return [...new Set(candidates)];
}

function asMetadataCandidates(issuer: string): string[] {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/$/, "");
  return [
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${url.origin}/.well-known/oauth-authorization-server`,
    `${url.origin}/.well-known/openid-configuration${path}`,
    `${url.origin}/.well-known/openid-configuration`,
  ].filter((value, index, all) => all.indexOf(value) === index);
}

/**
 * Descobre o authorization server do servidor MCP registrado.
 * Nunca inventa endpoint: sem PRM/AS metadata utilizável, erro honesto.
 */
export async function discoverMcpOAuth(
  serverUrl: string,
  fetchFn: FetchFn = fetch
): Promise<OAuthDiscoveryResult> {
  const guardedServer = guardHttps(serverUrl);
  if (!guardedServer) {
    return { ok: false, code: "OAUTH_BAD_URL", message: "URL do servidor MCP recusada pelo egress guard." };
  }

  // 1) Sonda: 401 com WWW-Authenticate aponta o PRM (RFC 9728).
  let prmUrl: string | null = null;
  let challengeScope: string | null = null;
  try {
    const probe = await fetchFn(guardedServer, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "plutao-os", version: "1.0" },
        },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const challenge = parseWwwAuthenticate(probe.headers.get("www-authenticate"));
    prmUrl = guardHttps(challenge.resourceMetadata);
    challengeScope = challenge.scope;
    await probe.text().catch(() => "");
  } catch (error) {
    // Domínio inexistente não se resolve tentando well-known: nomeia
    // a causa na hora em vez de culpar a descoberta.
    const failure = describeMcpFetchFailure(error, hostOf(guardedServer));
    if (failure.reason === "dns") {
      return { ok: false, code: "OAUTH_DISCOVERY_FAILED", message: failure.message };
    }
    /* outra falha da sonda: tenta os well-known mesmo assim */
  }

  // 2) Protected Resource Metadata → authorization_servers + resource.
  const prmCandidates = prmUrl ? [prmUrl, ...wellKnownCandidates(guardedServer)] : wellKnownCandidates(guardedServer);
  let issuer: string | null = null;
  let resource = guardedServer;
  let prmScope: string | null = null;
  for (const candidate of prmCandidates) {
    const url = guardHttps(candidate);
    if (!url) continue;
    try {
      const { status, json } = await fetchJson(url, fetchFn, {
        headers: { Accept: "application/json" },
      });
      if (status !== 200 || !json) continue;
      const servers = Array.isArray(json.authorization_servers)
        ? json.authorization_servers
        : [];
      const first = servers.map((s) => guardHttps(s)).find(Boolean);
      if (!first) continue;
      issuer = first;
      resource = guardHttps(json.resource) ?? guardedServer;
      const scopes = Array.isArray(json.scopes_supported)
        ? json.scopes_supported.filter((s): s is string => typeof s === "string")
        : [];
      prmScope = scopes.length > 0 ? scopes.join(" ") : null;
      break;
    } catch {
      continue;
    }
  }
  if (!issuer) {
    return {
      ok: false,
      code: "OAUTH_DISCOVERY_FAILED",
      message:
        "Não achei o servidor de autorização dessa plataforma (sem Protected Resource Metadata). Se ela te deu um token manual, cole a credencial no registro; se deu client_id, informe no campo manual.",
    };
  }

  // 3) Authorization Server Metadata (RFC 8414 / OIDC discovery).
  for (const candidate of asMetadataCandidates(issuer)) {
    const url = guardHttps(candidate);
    if (!url) continue;
    try {
      const { status, json } = await fetchJson(url, fetchFn, {
        headers: { Accept: "application/json" },
      });
      if (status !== 200 || !json) continue;
      const authorizationEndpoint = guardHttps(json.authorization_endpoint);
      const tokenEndpoint = guardHttps(json.token_endpoint);
      if (!authorizationEndpoint || !tokenEndpoint) continue;
      const methods = Array.isArray(json.token_endpoint_auth_methods_supported)
        ? json.token_endpoint_auth_methods_supported.filter(
            (m): m is string => typeof m === "string"
          )
        : ["client_secret_basic"];
      return {
        ok: true,
        discovery: {
          issuer: guardHttps(json.issuer) ?? issuer,
          authorizationEndpoint,
          tokenEndpoint,
          revocationEndpoint: guardHttps(json.revocation_endpoint),
          registrationEndpoint: guardHttps(json.registration_endpoint),
          resource,
          scope: challengeScope ?? prmScope,
          cimdSupported: json.client_id_metadata_document_supported === true,
          tokenAuthMethods: methods,
        },
      };
    } catch {
      continue;
    }
  }
  return {
    ok: false,
    code: "OAUTH_AS_METADATA_FAILED",
    message:
      "A plataforma anunciou um servidor de autorização, mas não consegui ler o metadata dele (endpoints de autorização/token). Tente de novo; se persistir, use token manual ou client_id manual.",
  };
}

export type OAuthRegistration =
  | { ok: true; clientId: string; clientSecret: string | null; tokenAuthMethod: string }
  | OAuthClientError;

/** Registro dinâmico de cliente (RFC 7591), cliente público com PKCE. */
export async function registerMcpOAuthClient(
  discovery: OAuthDiscovery,
  redirectUri: string,
  fetchFn: FetchFn = fetch
): Promise<OAuthRegistration> {
  if (!discovery.registrationEndpoint) {
    return {
      ok: false,
      code: "OAUTH_NO_REGISTRATION",
      message:
        "Essa plataforma não aceita registro dinâmico nem CIMD. Crie um app/cliente nela e informe o client_id no campo manual.",
    };
  }
  const preferNone = discovery.tokenAuthMethods.includes("none");
  try {
    const { status, json } = await fetchJson(discovery.registrationEndpoint, fetchFn, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_name: "Plutão OS",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: preferNone ? "none" : "client_secret_basic",
      }),
    });
    if ((status !== 200 && status !== 201) || !json || typeof json.client_id !== "string") {
      const detail =
        typeof json?.error_description === "string"
          ? json.error_description.slice(0, 200)
          : typeof json?.error === "string"
            ? json.error
            : `HTTP ${status}`;
      return {
        ok: false,
        code: "OAUTH_REGISTRATION_REFUSED",
        message: `A plataforma recusou o registro dinâmico do Plutão (${detail}). Isso é regra dela, não erro da sua conta: ela não aceita o endereço de retorno ${redirectUri}. Crie um app/cliente nela liberando esse endereço e informe o client_id manual aqui, ou teste com outro servidor MCP.`,
      };
    }
    return {
      ok: true,
      clientId: json.client_id,
      clientSecret: typeof json.client_secret === "string" ? json.client_secret : null,
      tokenAuthMethod:
        typeof json.token_endpoint_auth_method === "string"
          ? json.token_endpoint_auth_method
          : preferNone
            ? "none"
            : "client_secret_basic",
    };
  } catch (error) {
    return {
      ok: false,
      code: "OAUTH_REGISTRATION_FAILED",
      message: `Registro dinâmico do cliente OAuth não completou: ${describeMcpFetchFailure(error, hostOf(discovery.registrationEndpoint)).message}`,
    };
  }
}

/** PKCE S256 + state. O verifier fica cifrado; do state grava-se o hash. */
export function createPkceAndState(): {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
  stateHash: string;
} {
  const codeVerifier = randomBytes(48).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const state = randomBytes(32).toString("base64url");
  return { codeVerifier, codeChallenge, state, stateHash: hashOAuthState(state) };
}

export function hashOAuthState(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

export function oauthStateMatches(state: string, expectedHash: string | null): boolean {
  if (!state || !expectedHash) return false;
  const actual = Buffer.from(hashOAuthState(state));
  const expected = Buffer.from(expectedHash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function buildMcpAuthorizationUrl(opts: {
  discovery: OAuthDiscovery;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(opts.discovery.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", opts.clientId);
  url.searchParams.set("redirect_uri", opts.redirectUri);
  url.searchParams.set("state", opts.state);
  url.searchParams.set("code_challenge", opts.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", opts.discovery.resource);
  if (opts.discovery.scope) url.searchParams.set("scope", opts.discovery.scope);
  return url.toString();
}

function parseTokenResponse(
  status: number,
  json: Record<string, unknown> | null
): OAuthTokenResult {
  if (status !== 200 || !json || typeof json.access_token !== "string" || !json.access_token) {
    const detail =
      typeof json?.error_description === "string"
        ? json.error_description.slice(0, 200)
        : typeof json?.error === "string"
          ? json.error
          : `HTTP ${status}`;
    return {
      ok: false,
      code: "OAUTH_TOKEN_REFUSED",
      message: `A plataforma recusou a troca/renovação do token (${detail}).`,
    };
  }
  const expiresIn =
    typeof json.expires_in === "number" && Number.isFinite(json.expires_in)
      ? json.expires_in
      : null;
  return {
    ok: true,
    tokens: {
      accessToken: json.access_token,
      refreshToken: typeof json.refresh_token === "string" ? json.refresh_token : null,
      expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
      scope: typeof json.scope === "string" ? json.scope : null,
    },
  };
}

async function postToken(
  tokenEndpoint: string,
  form: Record<string, string>,
  client: { clientId: string; clientSecret: string | null; tokenAuthMethod: string | null },
  fetchFn: FetchFn
): Promise<OAuthTokenResult> {
  const endpoint = guardHttps(tokenEndpoint);
  if (!endpoint) {
    return { ok: false, code: "OAUTH_BAD_URL", message: "Endpoint de token recusado pelo egress guard." };
  }
  const body = new URLSearchParams(form);
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  };
  const method = client.tokenAuthMethod ?? (client.clientSecret ? "client_secret_basic" : "none");
  if (method === "client_secret_basic" && client.clientSecret) {
    const basic = Buffer.from(
      `${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`
    ).toString("base64");
    headers.Authorization = `Basic ${basic}`;
  } else if (method === "client_secret_post" && client.clientSecret) {
    body.set("client_secret", client.clientSecret);
    body.set("client_id", client.clientId);
  } else {
    body.set("client_id", client.clientId);
  }
  try {
    const { status, json } = await fetchJson(endpoint, fetchFn, {
      method: "POST",
      headers,
      body: body.toString(),
    });
    return parseTokenResponse(status, json);
  } catch (error) {
    return {
      ok: false,
      code: "OAUTH_TOKEN_FAILED",
      message: `Endpoint de token da plataforma não respondeu: ${describeMcpFetchFailure(error, hostOf(endpoint)).message}`,
    };
  }
}

export function exchangeMcpAuthorizationCode(
  opts: {
    tokenEndpoint: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
    resource: string | null;
    clientId: string;
    clientSecret: string | null;
    tokenAuthMethod: string | null;
  },
  fetchFn: FetchFn = fetch
): Promise<OAuthTokenResult> {
  const form: Record<string, string> = {
    grant_type: "authorization_code",
    code: opts.code,
    redirect_uri: opts.redirectUri,
    code_verifier: opts.codeVerifier,
  };
  if (opts.resource) form.resource = opts.resource;
  return postToken(opts.tokenEndpoint, form, opts, fetchFn);
}

export function refreshMcpOAuthToken(
  opts: {
    tokenEndpoint: string;
    refreshToken: string;
    resource: string | null;
    clientId: string;
    clientSecret: string | null;
    tokenAuthMethod: string | null;
  },
  fetchFn: FetchFn = fetch
): Promise<OAuthTokenResult> {
  const form: Record<string, string> = {
    grant_type: "refresh_token",
    refresh_token: opts.refreshToken,
  };
  if (opts.resource) form.resource = opts.resource;
  return postToken(opts.tokenEndpoint, form, opts, fetchFn);
}

/** Revogação RFC 7009, best-effort: desconectar local nunca depende dela. */
export async function revokeMcpOAuthToken(
  opts: {
    revocationEndpoint: string;
    token: string;
    clientId: string;
    clientSecret: string | null;
    tokenAuthMethod: string | null;
  },
  fetchFn: FetchFn = fetch
): Promise<boolean> {
  const endpoint = guardHttps(opts.revocationEndpoint);
  if (!endpoint) return false;
  const body = new URLSearchParams({ token: opts.token });
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  const method = opts.tokenAuthMethod ?? (opts.clientSecret ? "client_secret_basic" : "none");
  if (method === "client_secret_basic" && opts.clientSecret) {
    headers.Authorization = `Basic ${Buffer.from(
      `${encodeURIComponent(opts.clientId)}:${encodeURIComponent(opts.clientSecret)}`
    ).toString("base64")}`;
  } else {
    body.set("client_id", opts.clientId);
    if (method === "client_secret_post" && opts.clientSecret) {
      body.set("client_secret", opts.clientSecret);
    }
  }
  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers,
      body: body.toString(),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.text().catch(() => "");
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}
