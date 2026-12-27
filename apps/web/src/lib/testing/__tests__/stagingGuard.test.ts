import { describe, expect, it } from "vitest";
import {
  assertStagingBaseUrl,
  assertStagingDatabaseUrl,
  requireStagingE2EEnv,
  STAGING_CONFIRM_VALUE,
} from "../stagingGuard";

describe("assertStagingBaseUrl (fail-closed, nunca produção)", () => {
  it("recusa alvo ausente — sem default para produção", () => {
    expect(() => assertStagingBaseUrl(undefined)).toThrow("E2E_BASE_URL_MISSING");
    expect(() => assertStagingBaseUrl("")).toThrow("E2E_BASE_URL_MISSING");
    expect(() => assertStagingBaseUrl("  ")).toThrow("E2E_BASE_URL_MISSING");
  });

  it("recusa o host de produção mesmo com confirmação", () => {
    expect(() =>
      assertStagingBaseUrl("https://plutao-os.vercel.app", {
        confirm: STAGING_CONFIRM_VALUE,
      }),
    ).toThrow("E2E_TARGET_IS_PRODUCTION");
  });

  it("recusa host igual ao da URL de produção informada", () => {
    expect(() =>
      assertStagingBaseUrl("https://app.exemplo.com", {
        confirm: STAGING_CONFIRM_VALUE,
        productionBaseUrl: "https://app.exemplo.com",
      }),
    ).toThrow("E2E_TARGET_IS_PRODUCTION");
  });

  it("recusa remoto sem confirmação explícita de staging", () => {
    expect(() =>
      assertStagingBaseUrl("https://plutao-git-staging.exemplo.vercel.app"),
    ).toThrow("E2E_STAGING_NOT_CONFIRMED");
    expect(() =>
      assertStagingBaseUrl("https://plutao-git-staging.exemplo.vercel.app", {
        confirm: "sim",
      }),
    ).toThrow("E2E_STAGING_NOT_CONFIRMED");
  });

  it("aceita remoto https com confirmação e local sem confirmação", () => {
    expect(
      assertStagingBaseUrl("https://plutao-git-staging.exemplo.vercel.app", {
        confirm: STAGING_CONFIRM_VALUE,
      }).hostname,
    ).toBe("plutao-git-staging.exemplo.vercel.app");
    expect(assertStagingBaseUrl("http://127.0.0.1:3000").port).toBe("3000");
    expect(assertStagingBaseUrl("http://localhost:3000").hostname).toBe("localhost");
  });

  it("recusa http remoto, credencial embutida e URL inválida", () => {
    expect(() =>
      assertStagingBaseUrl("http://staging.exemplo.com", {
        confirm: STAGING_CONFIRM_VALUE,
      }),
    ).toThrow("E2E_BASE_URL_INVALID");
    expect(() =>
      assertStagingBaseUrl("https://user:pass@staging.exemplo.com", {
        confirm: STAGING_CONFIRM_VALUE,
      }),
    ).toThrow("E2E_BASE_URL_INVALID");
    expect(() => assertStagingBaseUrl("não-é-url")).toThrow("E2E_BASE_URL_INVALID");
  });
});

describe("assertStagingDatabaseUrl (fail-closed, nunca produção)", () => {
  const staging =
    "postgresql://u:p@ep-staging-123.sa-east-1.aws.neon.tech/plutao?sslmode=require";

  it("recusa ausente, pooled e não-postgres", () => {
    expect(() => assertStagingDatabaseUrl(undefined)).toThrow(
      "STAGING_DATABASE_URL_MISSING",
    );
    expect(() =>
      assertStagingDatabaseUrl(
        "postgresql://u:p@ep-x-pooler.sa-east-1.aws.neon.tech/plutao",
        { confirm: STAGING_CONFIRM_VALUE },
      ),
    ).toThrow("STAGING_DATABASE_URL_POOLED");
    expect(() =>
      assertStagingDatabaseUrl("https://exemplo.com/db", {
        confirm: STAGING_CONFIRM_VALUE,
      }),
    ).toThrow("STAGING_DATABASE_URL_INVALID");
  });

  it("recusa mesmo host+banco da produção informada", () => {
    expect(() =>
      assertStagingDatabaseUrl(staging, {
        confirm: STAGING_CONFIRM_VALUE,
        productionUrls: [
          "postgresql://outro:segredo@ep-staging-123.sa-east-1.aws.neon.tech/plutao",
        ],
      }),
    ).toThrow("STAGING_TARGET_IS_PRODUCTION");
  });

  it("recusa remoto sem confirmação; aceita com confirmação e local sem", () => {
    expect(() => assertStagingDatabaseUrl(staging)).toThrow("STAGING_NOT_CONFIRMED");
    expect(
      assertStagingDatabaseUrl(staging, { confirm: STAGING_CONFIRM_VALUE }).pathname,
    ).toBe("/plutao");
    expect(
      assertStagingDatabaseUrl("postgresql://plutao:plutao@127.0.0.1:5432/plutao_test")
        .hostname,
    ).toBe("127.0.0.1");
  });

  it("branch Neon distinta da produção passa (host diferente)", () => {
    expect(
      assertStagingDatabaseUrl(staging, {
        confirm: STAGING_CONFIRM_VALUE,
        productionUrls: [
          "postgresql://u:p@ep-producao-999.sa-east-1.aws.neon.tech/plutao",
        ],
      }).hostname,
    ).toContain("ep-staging-123");
  });
});

describe("requireStagingE2EEnv (sem skip silencioso)", () => {
  it("nomeia as variáveis ausentes sem vazar valores", () => {
    expect(() => requireStagingE2EEnv({})).toThrow(
      /E2E_ENV_MISSING.*E2E_BASE_URL.*E2E_EMAIL.*E2E_PASSWORD/,
    );
    expect(() =>
      requireStagingE2EEnv({ E2E_BASE_URL: "http://127.0.0.1:3000" }),
    ).toThrow(/E2E_EMAIL.*E2E_PASSWORD/);
  });

  it("produção no ambiente falha mesmo com credencial presente", () => {
    expect(() =>
      requireStagingE2EEnv({
        E2E_BASE_URL: "https://plutao-os.vercel.app",
        E2E_EMAIL: "alguem@exemplo.com",
        E2E_PASSWORD: "segredo-de-teste",
        PLUTAO_E2E_STAGING_CONFIRM: STAGING_CONFIRM_VALUE,
      }),
    ).toThrow("E2E_TARGET_IS_PRODUCTION");
  });

  it("ambiente de staging completo passa", () => {
    const env = requireStagingE2EEnv({
      E2E_BASE_URL: "http://127.0.0.1:3000",
      E2E_EMAIL: " dono@exemplo.com ",
      E2E_PASSWORD: "segredo-de-teste",
    });
    expect(env.email).toBe("dono@exemplo.com");
    expect(env.baseUrl.hostname).toBe("127.0.0.1");
  });
});
