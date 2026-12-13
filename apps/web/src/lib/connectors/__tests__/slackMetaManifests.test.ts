import { describe, expect, it } from "vitest";
import {
  CONNECTOR_MANIFESTS,
  getAllConnectorManifests,
  getConnectorManifest,
  slackManifest,
  metaManifest,
} from "../manifests";
import { buildAuthorizeUrl } from "../connectorOAuth";
import {
  assertRegistryCoverage,
  capabilityBlockReason,
  evaluateCapability,
  getCapabilityRegistry,
} from "@/lib/capabilities/registry";
import { getCatalogEntry } from "@plutao/domain";

describe("manifestos Slack e Meta", () => {
  it("estão registrados no registry de manifestos", () => {
    expect(CONNECTOR_MANIFESTS.slack).toBe(slackManifest);
    expect(CONNECTOR_MANIFESTS.meta).toBe(metaManifest);
    expect(getConnectorManifest("slack")).toBe(slackManifest);
    expect(getConnectorManifest("meta")).toBe(metaManifest);
    expect(getAllConnectorManifests()).toEqual(expect.arrayContaining([slackManifest, metaManifest]));
  });

  it("estão no catálogo público do domínio", () => {
    expect(getCatalogEntry("slack")?.displayName).toBe("Slack");
    expect(getCatalogEntry("meta")?.displayName).toBe("Meta (Instagram/Facebook)");
    expect(getCatalogEntry("slack")?.defaultScopes.length).toBeGreaterThan(0);
    expect(getCatalogEntry("meta")?.defaultScopes.length).toBeGreaterThan(0);
  });

  it.each([slackManifest, metaManifest])("$provider tem metadados declarativos válidos", (manifest) => {
    expect(manifest.displayName.length).toBeGreaterThan(0);
    expect(manifest.description.length).toBeGreaterThan(20);
    expect(manifest.category.length).toBeGreaterThan(0);
    expect(manifest.authMode).toBe("oauth");
    expect(manifest.baseUrl.startsWith("https://")).toBe(true);
    expect(manifest.runtimeOnly).toBeFalsy();
    expect(manifest.defaultServerUrl).toBe(manifest.baseUrl);
    const headers = manifest.headers?.("fake-token") ?? {};
    expect(headers.Authorization).toBe("Bearer fake-token");
  });

  it.each([
    [slackManifest, "SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET"],
    [metaManifest, "META_CLIENT_ID", "META_CLIENT_SECRET"],
  ] as const)("$0.provider declara OAuth com envs e endpoints https", (manifest, idEnv, secretEnv) => {
    expect(manifest.oauth).toBeDefined();
    expect(manifest.oauth?.clientIdEnv).toBe(idEnv);
    expect(manifest.oauth?.clientSecretEnv).toBe(secretEnv);
    expect(manifest.oauth?.authorizeUrl.startsWith("https://")).toBe(true);
    expect(manifest.oauth?.tokenUrl.startsWith("https://")).toBe(true);
    expect(manifest.oauth?.userinfoUrl.startsWith("https://")).toBe(true);
    expect(manifest.oauth?.tokenFormat).toBe("urlencoded");
  });

  it("não declara segredos literais no manifesto", () => {
    for (const manifest of [slackManifest, metaManifest]) {
      const serialized = JSON.stringify(manifest);
      expect(serialized).not.toMatch(/client_secret"\s*:\s*"[^"]+"/);
      expect(serialized).not.toMatch(/\bxox[baprs]-[A-Za-z0-9-]{10,}/);
      expect(serialized).not.toMatch(/\bEAA[A-Za-z0-9]{10,}/);
    }
  });

  it("escopos são únicos e não vazios", () => {
    for (const manifest of [slackManifest, metaManifest]) {
      const scopes = manifest.defaultScopes ?? [];
      expect(scopes.length).toBeGreaterThan(0);
      expect(new Set(scopes).size).toBe(scopes.length);
      for (const scope of scopes) expect(scope.trim().length).toBeGreaterThan(0);
    }
  });

  it("monta a URL de autorização do Slack com user_scope (não bot scope)", () => {
    const url = new URL(
      buildAuthorizeUrl("slack", { state: "state-123", redirectUri: "https://app.test/api/connectors/slack/callback" })
    );
    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app.test/api/connectors/slack/callback"
    );
    expect(url.searchParams.get("user_scope")).toContain("identity.basic");
    expect(url.searchParams.get("scope")).toBeNull();
  });

  it("monta a URL de autorização do Meta com response_type=code e escopos", () => {
    const url = new URL(
      buildAuthorizeUrl("meta", { state: "state-abc", redirectUri: "https://app.test/api/connectors/meta/callback" })
    );
    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v21.0/dialog/oauth");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("state-abc");
    expect(url.searchParams.get("scope")).toContain("instagram_basic");
  });

  it("extrai login sem rede a partir do payload do provedor", () => {
    expect(
      slackManifest.oauth?.extractUserLogin({ user: { name: "ana" }, team: { name: "Plutao" } })
    ).toBe("ana");
    expect(slackManifest.oauth?.extractUserLogin({ user: { id: "U123" } })).toBe("U123");
    expect(slackManifest.oauth?.extractUserLogin({ team: { name: "Plutao" } })).toBe("Plutao");
    expect(slackManifest.oauth?.extractUserLogin({})).toBe("");

    expect(metaManifest.oauth?.extractUserLogin({ id: "42", name: "Ana Souza" })).toBe("Ana Souza");
    expect(metaManifest.oauth?.extractUserLogin({ id: "42" })).toBe("42");
    expect(metaManifest.oauth?.extractUserLogin({})).toBe("");
  });

  it("prefere o token de usuário do Slack (authed_user) ao token de bot", () => {
    expect(
      slackManifest.oauth?.extractAccessToken?.({
        access_token: "xoxb-bot",
        authed_user: { access_token: "xoxp-user" },
      })
    ).toBe("xoxp-user");
    expect(slackManifest.oauth?.extractAccessToken?.({ access_token: "xoxb-bot" })).toBe("xoxb-bot");
    expect(slackManifest.oauth?.extractAccessToken?.({})).toBe("");
  });

  it.each([slackManifest, metaManifest])("$provider declara capabilities coerentes", (manifest) => {
    expect(manifest.capabilities.length).toBeGreaterThan(0);
    const names = new Set<string>();
    for (const cap of manifest.capabilities) {
      expect(cap.name).toMatch(/^[a-z][a-z0-9_.]*$/);
      expect(names.has(cap.name)).toBe(false);
      names.add(cap.name);
      expect(cap.description.length).toBeGreaterThan(5);
      expect(["read", "write"]).toContain(cap.mode);
      expect(cap.request.path.startsWith("/")).toBe(true);
      expect(["GET", "POST", "PUT", "PATCH", "DELETE"]).toContain(cap.request.method);
      if (cap.request.method === "GET") {
        expect(cap.request.path).not.toContain("{token}");
      }
      if (cap.mode === "write") {
        expect(cap.requiredArgs?.length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  it("capabilities de Slack/Meta são fail-closed (requer configuração)", () => {
    for (const manifest of [slackManifest, metaManifest]) {
      for (const cap of manifest.capabilities) {
        // Exceção F4: instagram_publish_reel executa por serviço dedicado
        // (cofre do bot + mandato + Write Gate), não pelo runner genérico.
        if (manifest.provider === "meta" && cap.name === "instagram_publish_reel") {
          expect(evaluateCapability(manifest.provider, cap.name).allowed).toBe(true);
          continue;
        }
        const decision = evaluateCapability(manifest.provider, cap.name);
        expect(decision.allowed).toBe(false);
        const reason = capabilityBlockReason(manifest.provider, cap.name);
        expect(reason).toBeTruthy();
        expect(reason).toContain("desabilitada");
      }
    }
  });

  it("registro cobre exatamente os manifestos (sem órfãs)", () => {
    expect(() => assertRegistryCoverage()).not.toThrow();
    const slackMeta = getCapabilityRegistry().filter(
      (entry) => entry.provider === "slack" || entry.provider === "meta"
    );
    expect(slackMeta.length).toBe(
      slackManifest.capabilities.length + metaManifest.capabilities.length
    );
    for (const entry of slackMeta) {
      // Só a publicação do Instagram (F4, serviço dedicado) é habilitada.
      expect(entry.enabled).toBe(entry.id === "meta.instagram_publish_reel");
    }
  });
});
