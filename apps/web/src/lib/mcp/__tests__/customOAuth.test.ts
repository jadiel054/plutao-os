import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildMcpAuthorizationUrl,
  createPkceAndState,
  discoverMcpOAuth,
  exchangeMcpAuthorizationCode,
  hashOAuthState,
  mcpOAuthCallbackUrl,
  mcpOAuthClientMetadataUrl,
  oauthStateMatches,
  parseWwwAuthenticate,
  refreshMcpOAuthToken,
  registerMcpOAuthClient,
  revokeMcpOAuthToken,
  type OAuthDiscovery,
} from "../customOAuth";
import { parseClientMetadataDocument } from "../clientMetadata";
import { parseCustomMcpServersPayload } from "../customServersView";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const DISCOVERY: OAuthDiscovery = {
  issuer: "https://auth.exemplo.com",
  authorizationEndpoint: "https://auth.exemplo.com/oauth/authorize",
  tokenEndpoint: "https://auth.exemplo.com/oauth/token",
  revocationEndpoint: "https://auth.exemplo.com/oauth/revoke",
  registrationEndpoint: "https://auth.exemplo.com/oauth/register",
  resource: "https://mcp.exemplo.com/mcp",
  scope: "mcp:read",
  cimdSupported: false,
  tokenAuthMethods: ["none"],
};

describe("OAuth cliente MCP — descoberta", () => {
  it("401 com resource_metadata → PRM → AS metadata", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push(url);
      if (url === "https://mcp.exemplo.com/mcp" && init?.method === "POST") {
        return new Response("no", {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer resource_metadata="https://mcp.exemplo.com/.well-known/oauth-protected-resource/mcp", scope="mcp:read"',
          },
        });
      }
      if (url === "https://mcp.exemplo.com/.well-known/oauth-protected-resource/mcp") {
        return json({
          resource: "https://mcp.exemplo.com/mcp",
          authorization_servers: ["https://auth.exemplo.com"],
          scopes_supported: ["mcp:read"],
        });
      }
      if (url === "https://auth.exemplo.com/.well-known/oauth-authorization-server") {
        return json({
          issuer: "https://auth.exemplo.com",
          authorization_endpoint: "https://auth.exemplo.com/oauth/authorize",
          token_endpoint: "https://auth.exemplo.com/oauth/token",
          revocation_endpoint: "https://auth.exemplo.com/oauth/revoke",
          registration_endpoint: "https://auth.exemplo.com/oauth/register",
          token_endpoint_auth_methods_supported: ["none"],
          client_id_metadata_document_supported: true,
        });
      }
      return new Response("nf", { status: 404 });
    }) as typeof fetch;

    const result = await discoverMcpOAuth("https://mcp.exemplo.com/mcp", fetchFn);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.discovery.authorizationEndpoint).toContain("/oauth/authorize");
      expect(result.discovery.cimdSupported).toBe(true);
      expect(result.discovery.scope).toBe("mcp:read");
      expect(result.discovery.resource).toBe("https://mcp.exemplo.com/mcp");
    }
    expect(seen[0]).toBe("https://mcp.exemplo.com/mcp");
  });

  it("sem PRM utilizável devolve erro honesto, sem inventar endpoint", async () => {
    const fetchFn = (async () => new Response("nf", { status: 404 })) as typeof fetch;
    const result = await discoverMcpOAuth("https://mcp.exemplo.com/mcp", fetchFn);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("OAUTH_DISCOVERY_FAILED");
  });

  it("endpoint descoberto interno/http é recusado pelo egress guard", async () => {
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return new Response("no", { status: 401 });
      if (url.includes("oauth-protected-resource")) {
        return json({
          resource: "https://mcp.exemplo.com/mcp",
          authorization_servers: ["https://auth.exemplo.com"],
        });
      }
      return json({
        issuer: "https://auth.exemplo.com",
        authorization_endpoint: "http://169.254.169.254/authorize",
        token_endpoint: "https://127.0.0.1/token",
      });
    }) as typeof fetch;
    const result = await discoverMcpOAuth("https://mcp.exemplo.com/mcp", fetchFn);
    expect(result.ok).toBe(false);
  });

  it("parse do WWW-Authenticate", () => {
    expect(
      parseWwwAuthenticate('Bearer realm="x", resource_metadata="https://a.b.co/prm", scope="mcp:read mcp:write"')
    ).toEqual({ resourceMetadata: "https://a.b.co/prm", scope: "mcp:read mcp:write" });
    expect(parseWwwAuthenticate(null)).toEqual({ resourceMetadata: null, scope: null });
  });
});

describe("OAuth cliente MCP — PKCE, state e URL de consentimento", () => {
  it("challenge é SHA-256 do verifier e state só confere pelo hash", () => {
    const { codeVerifier, codeChallenge, state, stateHash } = createPkceAndState();
    expect(codeChallenge).toBe(
      createHash("sha256").update(codeVerifier).digest("base64url")
    );
    expect(stateHash).toBe(hashOAuthState(state));
    expect(oauthStateMatches(state, stateHash)).toBe(true);
    expect(oauthStateMatches("outro-state", stateHash)).toBe(false);
    expect(oauthStateMatches(state, null)).toBe(false);
  });

  it("URL de autorização leva PKCE, state, resource e redirect fixa", () => {
    const url = new URL(
      buildMcpAuthorizationUrl({
        discovery: DISCOVERY,
        clientId: "cliente-1",
        redirectUri: mcpOAuthCallbackUrl("https://plutao-os.vercel.app"),
        state: "st",
        codeChallenge: "ch",
      })
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("resource")).toBe("https://mcp.exemplo.com/mcp");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://plutao-os.vercel.app/api/mcp-servers/oauth/callback"
    );
  });
});

describe("OAuth cliente MCP — registro, troca, renovação, revogação", () => {
  it("DCR registra cliente público com o callback fixo", async () => {
    let sent: Record<string, unknown> = {};
    const fetchFn = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      return json({ client_id: "dyn-123", token_endpoint_auth_method: "none" }, 201);
    }) as typeof fetch;
    const result = await registerMcpOAuthClient(
      DISCOVERY,
      mcpOAuthCallbackUrl("https://plutao-os.vercel.app"),
      fetchFn
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.clientId).toBe("dyn-123");
    expect(sent.redirect_uris).toEqual([
      "https://plutao-os.vercel.app/api/mcp-servers/oauth/callback",
    ]);
    expect(sent.token_endpoint_auth_method).toBe("none");
  });

  it("sem registration_endpoint, erro honesto pede client_id manual", async () => {
    const result = await registerMcpOAuthClient(
      { ...DISCOVERY, registrationEndpoint: null },
      "https://plutao-os.vercel.app/api/mcp-servers/oauth/callback",
      (async () => json({})) as typeof fetch
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("client_id");
  });

  it("troca de código manda verifier e devolve tokens com expiração", async () => {
    let form = "";
    const fetchFn = (async (_url: string, init: RequestInit) => {
      form = String(init.body);
      return json({
        access_token: "at-1",
        refresh_token: "rt-1",
        expires_in: 3600,
        scope: "mcp:read",
      });
    }) as typeof fetch;
    const result = await exchangeMcpAuthorizationCode(
      {
        tokenEndpoint: DISCOVERY.tokenEndpoint,
        code: "code-1",
        redirectUri: mcpOAuthCallbackUrl("https://plutao-os.vercel.app"),
        codeVerifier: "verifier-1",
        resource: DISCOVERY.resource,
        clientId: "dyn-123",
        clientSecret: null,
        tokenAuthMethod: "none",
      },
      fetchFn
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.tokens.accessToken).toBe("at-1");
      expect(result.tokens.refreshToken).toBe("rt-1");
      expect(result.tokens.expiresAt).toBeInstanceOf(Date);
    }
    const params = new URLSearchParams(form);
    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("code_verifier")).toBe("verifier-1");
    expect(params.get("client_id")).toBe("dyn-123");
  });

  it("renovação aceita rotação e recusa honesta sem vazar refresh", async () => {
    const okFetch = (async () =>
      json({ access_token: "at-2", refresh_token: "rt-2", expires_in: 60 })) as typeof fetch;
    const renewed = await refreshMcpOAuthToken(
      {
        tokenEndpoint: DISCOVERY.tokenEndpoint,
        refreshToken: "rt-secreto",
        resource: DISCOVERY.resource,
        clientId: "dyn-123",
        clientSecret: null,
        tokenAuthMethod: "none",
      },
      okFetch
    );
    expect(renewed.ok).toBe(true);
    if (renewed.ok) expect(renewed.tokens.refreshToken).toBe("rt-2");

    const denied = (async () =>
      json({ error: "invalid_grant" }, 400)) as typeof fetch;
    const refused = await refreshMcpOAuthToken(
      {
        tokenEndpoint: DISCOVERY.tokenEndpoint,
        refreshToken: "rt-secreto",
        resource: null,
        clientId: "dyn-123",
        clientSecret: null,
        tokenAuthMethod: "none",
      },
      denied
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).not.toContain("rt-secreto");
  });

  it("revogação é best-effort e nunca lança", async () => {
    const okFetch = (async () => new Response(null, { status: 200 })) as typeof fetch;
    await expect(
      revokeMcpOAuthToken(
        {
          revocationEndpoint: DISCOVERY.revocationEndpoint!,
          token: "rt-1",
          clientId: "dyn-123",
          clientSecret: null,
          tokenAuthMethod: "none",
        },
        okFetch
      )
    ).resolves.toBe(true);
    const boom = (async () => {
      throw new Error("rede caiu");
    }) as typeof fetch;
    await expect(
      revokeMcpOAuthToken(
        {
          revocationEndpoint: DISCOVERY.revocationEndpoint!,
          token: "rt-1",
          clientId: "dyn-123",
          clientSecret: null,
          tokenAuthMethod: "none",
        },
        boom
      )
    ).resolves.toBe(false);
  });
});

describe("híbrido Plutão↔Plutão — CIMD do cliente passa no servidor", () => {
  it("documento CIMD do Plutão é aceito pelo parser do servidor MCP", () => {
    const appUrl = "https://plutao-os.vercel.app";
    const clientId = mcpOAuthClientMetadataUrl(appUrl);
    const document = {
      client_id: clientId,
      client_name: "Plutão OS",
      redirect_uris: [mcpOAuthCallbackUrl(appUrl)],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
    const parsed = parseClientMetadataDocument(clientId, document);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.client.source).toBe("cimd");
      expect(parsed.client.redirectUris).toEqual([
        "https://plutao-os.vercel.app/api/mcp-servers/oauth/callback",
      ]);
      expect(parsed.client.grantTypes).toContain("refresh_token");
    }
  });

  it("payload público com token OAuth cifrado é descartado pelo parser", () => {
    const parsed = parseCustomMcpServersPayload({
      tableExists: true,
      servers: [
        {
          id: "1",
          name: "Ok",
          url: "https://a.b.co",
          tools: [],
          oauthStatus: "authorized",
          oauthScope: "mcp:read",
        },
        {
          id: "2",
          name: "Vazado",
          url: "https://a.b.co",
          tools: [],
          oauthAccessTokenEncrypted: "x",
        },
      ],
    });
    expect(parsed.servers.map((s) => s.id)).toEqual(["1"]);
    expect(parsed.servers[0]!.oauthStatus).toBe("authorized");
  });
});
