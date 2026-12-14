import { describe, expect, it } from "vitest";
import { listCustomMcpTools } from "../customClient";
import { discoverMcpOAuth } from "../customOAuth";
import {
  connectedCardModel,
  mcpEndpointCandidates,
  nextStepAfterProbe,
  normalizeMcpUrlInput,
  validateCustomMcpServerInput,
  type CustomMcpServerRecord,
} from "../customServersView";
import {
  describeMcpFetchFailure,
  probeCustomMcpEndpoint,
  resolveCustomMcpEndpoint,
} from "../customClient";

/**
 * Correção do fluxo MCP (2026-12-13): autocompletar domínio,
 * descoberta de endpoint, redirect automático de autorização e card
 * "Conectado ao Plutão" com Experimente.
 */
describe("autocompletar endereço MCP", () => {
  it("só o domínio completa https e pede descoberta de caminho", () => {
    const r = normalizeMcpUrlInput("mcp.csx.app");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.url).toBe("https://mcp.csx.app/");
      expect(r.needsPathDiscovery).toBe(true);
      expect(r.completed.join(" ")).toContain("https://");
    }
  });

  it("domínio com caminho completa só o esquema", () => {
    const r = normalizeMcpUrlInput("mcp.csx.app/datasus/mcp");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.url).toBe("https://mcp.csx.app/datasus/mcp");
      expect(r.needsPathDiscovery).toBe(false);
    }
  });

  it("http é promovido para https com feedback, nunca erro", () => {
    const r = validateCustomMcpServerInput({
      name: "Tabsus",
      url: "http://mcp.csx.app/mcp",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.input.url).toBe("https://mcp.csx.app/mcp");
      expect(r.input.completed.join(" ")).toContain("https");
    }
  });

  it("URL completa https passa sem completar nada", () => {
    const r = normalizeMcpUrlInput("https://mcp.csx.app/datasus/mcp");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.completed).toEqual([]);
  });

  it("esquema estranho e endereço interno recusam com campo url", () => {
    for (const url of ["ftp://mcp.exemplo.com/mcp", "localhost", "192.168.0.10", "intranet"]) {
      const r = validateCustomMcpServerInput({ name: "X", url });
      expect(r.ok, url).toBe(false);
      if (!r.ok) expect(r.field).toBe("url");
    }
  });

  it("candidatos de descoberta na ordem, URL explícita não sonda outros", () => {
    expect(mcpEndpointCandidates("https://mcp.csx.app/")).toEqual([
      "https://mcp.csx.app/mcp",
      "https://mcp.csx.app/datasus/mcp",
      "https://mcp.csx.app/sse",
      "https://mcp.csx.app/mcp/sse",
      "https://mcp.csx.app/",
    ]);
    expect(mcpEndpointCandidates("https://mcp.csx.app/datasus/mcp")).toEqual([
      "https://mcp.csx.app/datasus/mcp",
    ]);
  });
});

function rpcOk(): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26" } }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

describe("descoberta de endpoint MCP", () => {
  it("acha /datasus/mcp depois do /mcp dar 404", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string) => {
      seen.push(String(url));
      if (String(url).endsWith("/datasus/mcp")) return rpcOk();
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const r = await resolveCustomMcpEndpoint("https://mcp.csx.app/", null, fetchFn);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.url).toBe("https://mcp.csx.app/datasus/mcp");
      expect(r.probe.kind).toBe("connected");
    }
    expect(seen[0]).toBe("https://mcp.csx.app/mcp");
  });

  it("401 no caminho vira auth_required (dispara redirect automático)", async () => {
    const fetchFn = (async () =>
      new Response("unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer resource_metadata="https://mcp.csx.app/.well-known/oauth-protected-resource"' },
      })) as typeof fetch;
    const probe = await probeCustomMcpEndpoint("https://mcp.csx.app/mcp", null, fetchFn);
    expect(probe.kind).toBe("auth_required");
    expect(nextStepAfterProbe(probe.kind, false)).toBe("oauth_redirect");
    expect(nextStepAfterProbe(probe.kind, true)).toBe("needs_credential");
  });

  it("nenhum caminho MCP: erro honesto com o que foi tentado", async () => {
    const fetchFn = (async () => new Response("nope", { status: 404 })) as typeof fetch;
    const r = await resolveCustomMcpEndpoint("https://mcp.exemplo.com/", null, fetchFn);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.tried.length).toBe(5);
  });

  it("decisão do fluxo: conectado testa e mostra card", () => {
    expect(nextStepAfterProbe("connected", false)).toBe("test_and_show_connected");
    expect(nextStepAfterProbe("unreachable", false)).toBe("registered_with_error");
    expect(nextStepAfterProbe("not_mcp", false)).toBe("registered_with_error");
  });

  // Caso real 2026-12-13: "mcp.csx.app" não existe no DNS (o host
  // real do Tabsus é mcp.c8x.app); o undici resume em "fetch failed"
  // e a causa ENOTFOUND ficava escondida em error.cause.
  it("domínio inexistente nomeia o DNS e para na primeira sondagem", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      const cause = Object.assign(new Error("getaddrinfo ENOTFOUND mcp.csx.app"), {
        code: "ENOTFOUND",
      });
      throw Object.assign(new TypeError("fetch failed"), { cause });
    }) as typeof fetch;
    const r = await resolveCustomMcpEndpoint("https://mcp.csx.app/", null, fetchFn);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("dns");
      expect(r.lastMessage).toContain("não existe no DNS");
      expect(r.lastMessage).toContain("mcp.csx.app");
      expect(r.lastMessage).not.toContain("fetch failed");
      expect(r.tried.length).toBe(1);
    }
    expect(calls).toBe(1);
  });

  it("causas de rede têm nome próprio, nunca fetch failed cru", () => {
    const wrap = (code: string) =>
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error(code), { code }),
      });
    expect(describeMcpFetchFailure(wrap("ECONNREFUSED"), "mcp.exemplo.com").reason).toBe("refused");
    expect(describeMcpFetchFailure(wrap("UND_ERR_CONNECT_TIMEOUT"), "mcp.exemplo.com").reason).toBe(
      "connect_timeout"
    );
    expect(describeMcpFetchFailure(wrap("CERT_HAS_EXPIRED"), "mcp.exemplo.com").reason).toBe("tls");
    expect(describeMcpFetchFailure(wrap("ECONNRESET"), "mcp.exemplo.com").reason).toBe("reset");
    for (const code of ["ECONNREFUSED", "CERT_HAS_EXPIRED", "ECONNRESET"]) {
      expect(describeMcpFetchFailure(wrap(code), "mcp.exemplo.com").message).not.toContain(
        "fetch failed"
      );
    }
  });
});

describe("card de conectado (padrão Grok)", () => {
  it("ícone, título, subtítulo e os dois botões", () => {
    const server: CustomMcpServerRecord = {
      id: "1",
      name: "Tabsus",
      url: "https://mcp.csx.app/datasus/mcp",
      transport: "streamable_http",
      state: "connected",
      hasSecret: false,
      oauthStatus: "authorized",
      oauthScope: null,
      oauthTokenExpiresAt: null,
      tools: [
        { name: "consultar", description: "", readOnly: true },
        { name: "buscar", description: "", readOnly: true },
      ],
      lastError: null,
      lastTestedAt: null,
      createdAt: "",
      updatedAt: "",
    };
    const model = connectedCardModel(server);
    expect(model.title).toBe("Tabsus está conectado");
    expect(model.subtitle).toBe("Agora você pode usá-lo no chat com o Plutão");
    expect(model.detail).toContain("2 ferramenta");
    expect(model.iconInitial).toBe("T");
    expect(model.faviconUrl).toBe("https://mcp.csx.app/favicon.ico");
    expect(model.toolNames).toEqual(["consultar", "buscar"]);
    expect(model.primaryLabel).toBe("Converse com o Plutão");
    expect(model.primaryHref).toBe("/chat?new=1");
    expect(model.secondaryLabel).toBe("Conecte mais aplicativos");
  });
});

describe("causa nomeada em toda superfície MCP", () => {
  const dnsFetch = (async () => {
    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND mcp.csx.app"), {
      code: "ENOTFOUND",
    });
    throw Object.assign(new TypeError("fetch failed"), { cause });
  }) as typeof fetch;

  // Caso real 2026-12-13: URL completa registrada, botão Testar deu
  // "fetch failed" cru. A causa tem nome e host em toda superfície.
  it("Testar (listar ferramentas) nomeia DNS e host, nunca fetch failed", async () => {
    const r = await listCustomMcpTools("https://mcp.csx.app/datasus/mcp", null, dnsFetch);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("não existe no DNS");
      expect(r.message).toContain("mcp.csx.app");
      expect(r.message).not.toContain("fetch failed");
    }
  });

  it("descoberta OAuth com domínio inexistente nomeia o DNS na hora", async () => {
    const r = await discoverMcpOAuth("https://mcp.csx.app/datasus/mcp", dnsFetch);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("não existe no DNS");
      expect(r.message).toContain("mcp.csx.app");
    }
  });
});
