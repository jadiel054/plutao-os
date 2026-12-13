import { describe, expect, it } from "vitest";
import { CONNECTOR_MANIFESTS } from "../manifests";
import {
  countConnectorEntriesByState,
  deriveConnectorDisplayState,
  filterConnectorEntries,
  listConnectorCategories,
  sanitizeConnectorListing,
  toConnectorListingEntry,
  type CapabilityStatusMap,
  type ConnectorListingEntry,
} from "../listing";
import { evaluateCapability } from "@/lib/capabilities/registry";

const NOW = new Date("2026-06-01T12:00:00.000Z");

const enabledStatus: CapabilityStatusMap = Object.fromEntries(
  Object.values(CONNECTOR_MANIFESTS).flatMap((manifest) =>
    manifest.capabilities.map((cap) => {
      const decision = evaluateCapability(manifest.provider, cap.name);
      return [
        `${manifest.provider}.${cap.name}`,
        { enabled: decision.allowed, reason: decision.allowed ? null : decision.message },
      ];
    })
  )
);

function rawGithub(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "conn-1",
    provider: "github",
    status: "connected",
    serverUrl: "https://api.github.com",
    accountLogin: "octocat",
    accountLabel: "Octo Cat",
    capabilities: [{ name: "repos_list", kind: "rest_api", mode: "read" }],
    scopes: ["repo", "read:user", "repo"],
    lastError: null,
    connectedAt: "2026-01-10T10:00:00.000Z",
    tokenExpiresAt: null,
    updatedAt: "2026-02-01T10:00:00.000Z",
    ...overrides,
  };
}

function entry(overrides: Partial<ConnectorListingEntry> = {}): ConnectorListingEntry {
  const base = toConnectorListingEntry(rawGithub(), {
    now: NOW,
    oauthConfigured: true,
    capabilityStatus: enabledStatus,
  });
  if (!base) throw new Error("fixture inválida");
  return { ...base, ...overrides };
}

describe("deriveConnectorDisplayState", () => {
  it("conectado sem expiração informada permanece conectado", () => {
    const res = deriveConnectorDisplayState({ status: "connected", tokenExpiresAt: null }, NOW);
    expect(res.state).toBe("connected");
    expect(res.reason).toContain("não informou data de expiração");
  });

  it("erro, autorização e reconexão viram atenção", () => {
    expect(deriveConnectorDisplayState({ status: "error" }, NOW).state).toBe("attention");
    expect(deriveConnectorDisplayState({ status: "authorizing" }, NOW).state).toBe("attention");
    expect(deriveConnectorDisplayState({ status: "reconnecting" }, NOW).state).toBe("attention");
  });

  it("desconectado é estado vazio explícito", () => {
    const res = deriveConnectorDisplayState({ status: "disconnected" }, NOW);
    expect(res.state).toBe("disconnected");
    expect(res.reason).toContain("Nenhuma credencial salva");
  });

  it("token vencido vira expirado", () => {
    const res = deriveConnectorDisplayState(
      { status: "connected", tokenExpiresAt: "2026-05-31T12:00:00.000Z" },
      NOW
    );
    expect(res.state).toBe("expired");
    expect(res.reason).toContain("expirou");
  });

  it("token prestes a vencer vira atenção", () => {
    const res = deriveConnectorDisplayState(
      { status: "connected", tokenExpiresAt: "2026-06-03T12:00:00.000Z" },
      NOW
    );
    expect(res.state).toBe("attention");
    expect(res.reason).toContain("expira em");
  });

  it("token válido distante permanece conectado", () => {
    const res = deriveConnectorDisplayState(
      { status: "connected", tokenExpiresAt: "2026-12-01T12:00:00.000Z" },
      NOW
    );
    expect(res.state).toBe("connected");
    expect(res.reason).toContain("válida até");
  });

  it("data inválida é tratada como não informada", () => {
    const res = deriveConnectorDisplayState(
      { status: "connected", tokenExpiresAt: "não é data" },
      NOW
    );
    expect(res.state).toBe("connected");
  });
});

describe("toConnectorListingEntry — sanitização", () => {
  it("descarta campos desconhecidos e nunca vaza tokens/estado OAuth", () => {
    const res = toConnectorListingEntry(
      rawGithub({
        accessToken: "ghp_supersecretvalue1234567890abcdefghij",
        accessTokenEnc: "iv:tag:cipher",
        refreshTokenEnc: "iv:tag:cipher",
        oauthState: "state-secreto",
        clientSecret: "client-secret-value",
        access_token: "outro-token",
      }),
      { now: NOW, oauthConfigured: true, capabilityStatus: enabledStatus }
    );
    expect(res).not.toBeNull();
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain("supersecretvalue");
    expect(serialized).not.toContain("iv:tag:cipher");
    expect(serialized).not.toContain("state-secreto");
    expect(serialized).not.toContain("client-secret-value");
    for (const key of ["accessToken", "accessTokenEnc", "refreshTokenEnc", "oauthState", "clientSecret"]) {
      expect(res as unknown as Record<string, unknown>).not.toHaveProperty(key);
    }
  });

  it("sanitiza o último erro (token vira [redacted])", () => {
    const res = toConnectorListingEntry(
      rawGithub({ status: "error", lastError: "Falha OAuth: token ghp_abcdefghijklmnopqrstuvwxyz0123456789 inválido" }),
      { now: NOW, oauthConfigured: true, capabilityStatus: enabledStatus }
    );
    expect(res?.lastError).toBeTruthy();
    expect(res?.lastError).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(res?.lastError).toContain("[redacted]");
    expect(res?.displayState).toBe("attention");
  });

  it("limita o tamanho do erro e dos textos", () => {
    const res = toConnectorListingEntry(
      rawGithub({
        status: "error",
        lastError: "x".repeat(2000),
        accountLogin: "a".repeat(400),
      }),
      { now: NOW, oauthConfigured: true, capabilityStatus: enabledStatus }
    );
    expect((res?.lastError ?? "").length).toBeLessThanOrEqual(500);
    expect((res?.accountLogin ?? "").length).toBeLessThanOrEqual(160);
  });

  it("normaliza escopos (dedupe, limite e itens inválidos)", () => {
    const res = toConnectorListingEntry(
      rawGithub({ scopes: ["repo", "repo", 42, null, "  ", "workflow"] }),
      { now: NOW, oauthConfigured: true, capabilityStatus: enabledStatus }
    );
    expect(res?.scopes).toEqual(["repo", "workflow"]);
  });

  it("rejeita provedor desconhecido, interno e payloads inválidos", () => {
    const opts = { now: NOW, capabilityStatus: enabledStatus };
    expect(toConnectorListingEntry(rawGithub({ provider: "desconhecido" }), opts)).toBeNull();
    expect(toConnectorListingEntry(rawGithub({ provider: "artemis" }), opts)).toBeNull();
    expect(toConnectorListingEntry(null, opts)).toBeNull();
    expect(toConnectorListingEntry([], opts)).toBeNull();
    expect(toConnectorListingEntry("github", opts)).toBeNull();
  });

  it("status desconhecido é tratado como erro (fail-safe)", () => {
    const res = toConnectorListingEntry(rawGithub({ status: "hacked" }), {
      now: NOW,
      capabilityStatus: enabledStatus,
    });
    expect(res?.status).toBe("error");
    expect(res?.displayState).toBe("attention");
  });

  it("marca 'requer configuração' quando alguma capability está bloqueada", () => {
    const slack = toConnectorListingEntry(
      {
        id: "virtual:slack",
        provider: "slack",
        status: "disconnected",
        scopes: [],
        lastError: null,
        connectedAt: null,
        tokenExpiresAt: null,
        updatedAt: NOW.toISOString(),
      },
      { now: NOW, oauthConfigured: false, capabilityStatus: enabledStatus }
    );
    expect(slack).not.toBeNull();
    expect(slack?.capabilities.length).toBeGreaterThan(0);
    expect(slack?.capabilities.every((c) => c.enabled === false)).toBe(true);
    expect(slack?.requiresConfiguration).toBe(true);
    expect(slack?.credentialRequirements.join(" ")).toContain("SLACK_CLIENT_ID");
    expect(slack?.oauthConfigured).toBe(false);

    const github = toConnectorListingEntry(rawGithub(), {
      now: NOW,
      oauthConfigured: true,
      capabilityStatus: enabledStatus,
    });
    expect(github?.requiresConfiguration).toBe(false);
  });

  it("expõe expiração de token real e estado derivado", () => {
    const res = toConnectorListingEntry(
      rawGithub({ tokenExpiresAt: "2026-05-01T12:00:00.000Z" }),
      { now: NOW, oauthConfigured: true, capabilityStatus: enabledStatus }
    );
    expect(res?.tokenExpiresAt).toBe("2026-05-01T12:00:00.000Z");
    expect(res?.displayState).toBe("expired");
  });

  it("não aplica oauthConfigured a provedores de token", () => {
    const res = toConnectorListingEntry(
      { ...rawGithub({ provider: "stripe", status: "connected" }) },
      { now: NOW, oauthConfigured: true, capabilityStatus: enabledStatus }
    );
    expect(res?.authMode).toBe("token");
    expect(res?.oauthConfigured).toBeNull();
  });
});

describe("sanitizeConnectorListing", () => {
  it("remove inválidos, duplicados e mantém ordem", () => {
    const list = sanitizeConnectorListing(
      [
        rawGithub({ provider: "slack" }),
        rawGithub({ provider: "slack" }),
        rawGithub({ provider: "artemis" }),
        null,
        rawGithub(),
      ],
      { now: NOW, oauthConfiguredByProvider: { slack: true }, capabilityStatus: enabledStatus }
    );
    expect(list.map((e) => e.provider)).toEqual(["slack", "github"]);
    expect(list[0]?.oauthConfigured).toBe(true);
  });

  it("lista vazia ou não-array vira lista vazia", () => {
    expect(sanitizeConnectorListing(null)).toEqual([]);
    expect(sanitizeConnectorListing({})).toEqual([]);
    expect(sanitizeConnectorListing([])).toEqual([]);
  });
});

describe("filtros e contadores", () => {
  const list: ConnectorListingEntry[] = [
    entry({ provider: "github", displayName: "GitHub", category: "desenvolvedores", displayState: "connected" }),
    entry({
      provider: "slack",
      displayName: "Slack",
      description: "Canais e mensagens do workspace",
      category: "comunicacao",
      displayState: "attention",
      capabilities: [],
      scopes: ["identity.basic", "channels:read"],
    }),
    entry({
      provider: "stripe",
      displayName: "Stripe",
      category: "finanças",
      displayState: "expired",
      capabilities: [],
    }),
    entry({
      provider: "vercel",
      displayName: "Vercel",
      category: "desenvolvedores",
      displayState: "disconnected",
      capabilities: [],
    }),
  ];

  it("busca por nome, provedor, escopo e capability (sem acento)", () => {
    expect(filterConnectorEntries(list, { query: "slack" }).map((e) => e.provider)).toEqual(["slack"]);
    expect(filterConnectorEntries(list, { query: "channels:read" }).map((e) => e.provider)).toEqual(["slack"]);
    expect(filterConnectorEntries(list, { query: "repos_list" }).map((e) => e.provider)).toEqual(["github"]);
    expect(filterConnectorEntries(list, { query: "comunicação" }).map((e) => e.provider)).toEqual(["slack"]);
    expect(filterConnectorEntries(list, { query: "mensagens" }).map((e) => e.provider)).toEqual(["slack"]);
    expect(filterConnectorEntries(list, { query: "" })).toHaveLength(4);
  });

  it("combina categoria e estado", () => {
    expect(
      filterConnectorEntries(list, { category: "desenvolvedores" }).map((e) => e.provider)
    ).toEqual(["github", "vercel"]);
    expect(
      filterConnectorEntries(list, { category: "desenvolvedores", state: "connected" }).map((e) => e.provider)
    ).toEqual(["github"]);
    expect(filterConnectorEntries(list, { state: "expired" }).map((e) => e.provider)).toEqual(["stripe"]);
    expect(filterConnectorEntries(list, { category: "todas", state: "todos" })).toHaveLength(4);
  });

  it("retorna vazio quando nada corresponde (estado vazio da UI)", () => {
    expect(filterConnectorEntries(list, { query: "inexistente" })).toEqual([]);
    expect(filterConnectorEntries(list, { category: "social" })).toEqual([]);
  });

  it("conta por estado e lista categorias em ordem estável", () => {
    expect(countConnectorEntriesByState(list)).toEqual({
      connected: 1,
      attention: 1,
      expired: 1,
      disconnected: 1,
    });
    expect(listConnectorCategories(list)).toEqual(["desenvolvedores", "finanças", "comunicacao"]);
  });
});

describe("honestidade do conector (fatia 5)", () => {
  it("youtube/meta publicam pelo cofre: sem botão de conectar aqui, com caminho", async () => {
    const { connectorHonesty } = await import("../listing");
    for (const provider of ["youtube", "meta"]) {
      const h = connectorHonesty(provider);
      expect(h.level).toBe("vault");
      expect(h.connectableHere).toBe(false);
      expect(h.testable).toBe(false);
      expect(h.actionHref).toBe("/bots/loja");
    }
  });

  it("slack é casca fail-closed nomeada; neon/stripe são parciais testáveis", async () => {
    const { connectorHonesty } = await import("../listing");
    expect(connectorHonesty("slack").level).toBe("fail_closed");
    expect(connectorHonesty("slack").testable).toBe(false);
    expect(connectorHonesty("neon").level).toBe("partial");
    expect(connectorHonesty("stripe").testable).toBe(true);
    expect(connectorHonesty("github").level).toBe("full");
    expect(connectorHonesty("desconhecido").connectableHere).toBe(false);
  });

  it("requiresConfiguration só quando nenhuma ferramenta executa", () => {
    const meta = toConnectorListingEntry(
      { ...rawGithub(), provider: "meta", status: "disconnected" },
      { now: NOW, capabilityStatus: enabledStatus }
    );
    // Meta tem publish habilitado: banner de bloqueio total seria mentira.
    expect(meta?.requiresConfiguration).toBe(false);
    const slack = toConnectorListingEntry(
      { ...rawGithub(), provider: "slack", status: "disconnected" },
      { now: NOW, capabilityStatus: enabledStatus }
    );
    expect(slack?.requiresConfiguration).toBe(true);
  });

  it("agrupa por categoria para os grupos expansíveis", async () => {
    const { groupConnectorEntries } = await import("../listing");
    const entries = sanitizeConnectorListing(
      [
        { ...rawGithub(), provider: "github" },
        { ...rawGithub(), provider: "stripe", status: "disconnected" },
        { ...rawGithub(), provider: "neon", status: "disconnected" },
      ],
      { now: NOW, capabilityStatus: enabledStatus }
    );
    const groups = groupConnectorEntries(entries);
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.flatMap((g) => g.entries.map((e) => e.provider)).sort()).toEqual([
      "github",
      "neon",
      "stripe",
    ]);
  });
});
