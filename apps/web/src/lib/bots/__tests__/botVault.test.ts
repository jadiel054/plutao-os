/**
 * Cofre do bot (F4): máscara, validação de entrada, DTO sem segredo e
 * cifra AES-256-GCM (round-trip) reusando lib/connectors/crypto.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  maskUsername,
  parseBotVaultBody,
  validateBotCredentialInput,
} from "../botVaultView";
import { saveBotCredentialForBot, toBotCredentialRecord } from "../botVault";
import { decryptToken, encryptToken } from "@/lib/connectors/crypto";

describe("maskUsername", () => {
  it("mantém primeira e última letra", () => {
    expect(maskUsername("jadielalves")).toBe("j***s");
    expect(maskUsername("@jadiel_a_ofc")).toBe("@***c");
  });
  it("curto demais ou vazio não vaza", () => {
    expect(maskUsername("ab")).toBe("***");
    expect(maskUsername("")).toBeNull();
    expect(maskUsername(null)).toBeNull();
    expect(maskUsername(undefined)).toBeNull();
  });
});

describe("validateBotCredentialInput", () => {
  const base = {
    site: "instagram.com",
    label: "Token Meta",
    username: "@jadiel_a_ofc",
    purpose: "instagram_publish",
    secret: "EAAG-token-de-teste",
    igUserId: "17841400008460056",
  };

  it("aceita credencial de publicação completa e monta metadata sem segredo", () => {
    const result = validateBotCredentialInput(base);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.input.metadata).toEqual({
        igUserId: "17841400008460056",
        username: "jadiel_a_ofc",
      });
      expect(JSON.stringify(result.input.metadata)).not.toContain("EAAG");
    }
  });

  it("exige ID numérico da conta para publicar", () => {
    const result = validateBotCredentialInput({ ...base, igUserId: "jadiel" });
    expect(result.ok).toBe(false);
  });

  it("recusa segredo vazio, finalidade inválida e site vazio", () => {
    expect(validateBotCredentialInput({ ...base, secret: "  " }).ok).toBe(false);
    expect(validateBotCredentialInput({ ...base, purpose: "outra" }).ok).toBe(false);
    expect(validateBotCredentialInput({ ...base, site: "" }).ok).toBe(false);
    expect(validateBotCredentialInput(null).ok).toBe(false);
  });

  it("genérica não exige igUserId", () => {
    const result = validateBotCredentialInput({
      site: "plutao-os.vercel.app",
      label: "Conta Plutão (testes)",
      username: "jadiel",
      purpose: "generic",
      secret: "senha-de-teste",
    });
    expect(result.ok).toBe(true);
  });
});

describe("DTO do cofre nunca carrega segredo", () => {
  it("toBotCredentialRecord não inclui secret nem cifrado", () => {
    const record = toBotCredentialRecord({
      id: "cred-1",
      userId: "user-1",
      botId: "bot-1",
      site: "instagram.com",
      label: "Token Meta",
      usernameMasked: "j***c",
      purpose: "instagram_publish",
      secretEncrypted: "iv:tag:ciphertext-secreto",
      metadata: { igUserId: "17841400008460056" },
      lastUsedAt: null,
      createdAt: new Date("2026-12-13T00:00:00Z"),
      updatedAt: new Date("2026-12-13T00:00:00Z"),
    });
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain("ciphertext-secreto");
    expect(serialized).not.toContain("secret");
    expect(record.usernameMasked).toBe("j***c");
  });

  it("parser do cliente descarta linha que venha com campo de segredo", () => {
    const parsed = parseBotVaultBody({
      tableExists: true,
      credentials: [
        {
          id: "ok",
          site: "instagram.com",
          label: "Token",
          usernameMasked: "j***c",
          purpose: "instagram_publish",
          metadata: {},
          lastUsedAt: null,
          createdAt: "",
          updatedAt: "",
        },
        {
          id: "vazou",
          site: "instagram.com",
          label: "Token",
          secretEncrypted: "iv:tag:abc",
          purpose: "instagram_publish",
        },
      ],
    });
    expect(parsed.credentials.map((c) => c.id)).toEqual(["ok"]);
  });
});

describe("cifra do cofre (AES-256-GCM via connectors/crypto)", () => {
  const original = process.env.CONNECTOR_TOKEN_SECRET;
  beforeEach(() => {
    process.env.CONNECTOR_TOKEN_SECRET = "segredo-de-teste-do-cofre-f4";
  });
  afterEach(() => {
    if (original === undefined) delete process.env.CONNECTOR_TOKEN_SECRET;
    else process.env.CONNECTOR_TOKEN_SECRET = original;
  });

  it("cifra e decifra de volta, sem o valor aparecer no cifrado", () => {
    const secret = "EAAG-token-meta-super-secreto";
    const encrypted = encryptToken(secret);
    expect(encrypted).not.toContain(secret);
    expect(encrypted.split(":")).toHaveLength(3);
    expect(decryptToken(encrypted)).toBe(secret);
  });

  it("cada cifra usa IV novo (mesmo valor, cifrados diferentes)", () => {
    expect(encryptToken("mesmo")).not.toBe(encryptToken("mesmo"));
  });
});

describe("validateBotCredentialInput youtube_publish (F5)", () => {
  const base = {
    site: "youtube.com",
    label: "OAuth YouTube — publicação de Shorts",
    username: "@meu_canal",
    purpose: "youtube_publish",
    clientId: "abc.apps.googleusercontent.com",
    clientSecret: "client-secret-valor",
    refreshToken: "1//refresh-valor",
  };

  it("compõe o segredo JSON e guarda clientId/canal em metadata", () => {
    const result = validateBotCredentialInput(base);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.parse(result.input.secret)).toEqual({
        clientSecret: "client-secret-valor",
        refreshToken: "1//refresh-valor",
      });
      expect(result.input.metadata).toEqual({
        clientId: "abc.apps.googleusercontent.com",
        channelHandle: "meu_canal",
      });
      expect(result.input.purpose).toBe("youtube_publish");
    }
  });

  it("sem clientId, clientSecret ou refreshToken recusa explicando", () => {
    expect(validateBotCredentialInput({ ...base, clientId: "" }).ok).toBe(false);
    expect(validateBotCredentialInput({ ...base, clientSecret: "  " }).ok).toBe(false);
    expect(validateBotCredentialInput({ ...base, refreshToken: "" }).ok).toBe(false);
  });
});

describe("login de site no cofre generalizado (F4 fogo)", () => {
  it("normaliza origem: URL completa e host puro viram a mesma origem", async () => {
    const { normalizeSiteOrigin } = await import("../botVaultView");
    expect(normalizeSiteOrigin("https://www.MercadoLivre.com.br/login?x=1")).toBe(
      "https://www.mercadolivre.com.br"
    );
    expect(normalizeSiteOrigin("mercadolivre.com.br")).toBe("https://mercadolivre.com.br");
    expect(normalizeSiteOrigin("não é site")).toBeNull();
    expect(normalizeSiteOrigin("javascript:alert(1)")).toBeNull();
    expect(normalizeSiteOrigin("")).toBeNull();
  });

  it("valida site_login: usuário+senha juntos no payload, metadata sem segredo", () => {
    const result = validateBotCredentialInput({
      purpose: "site_login",
      site: "https://shopee.com.br/buyer/login",
      label: "",
      username: "jadiel@exemplo.com",
      secret: "senha-secreta",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.input.site).toBe("https://shopee.com.br");
      expect(result.input.label).toBe("shopee.com.br");
      expect(JSON.parse(result.input.secret)).toEqual({
        username: "jadiel@exemplo.com",
        method: "email_password",
        password: "senha-secreta",
      });
      expect(JSON.stringify(result.input.metadata)).not.toContain("senha-secreta");
      expect(JSON.stringify(result.input.metadata)).not.toContain("jadiel@exemplo.com");
    }
    expect(
      validateBotCredentialInput({ purpose: "site_login", site: "shopee.com.br", secret: "x" }).ok
    ).toBe(false);
    expect(
      validateBotCredentialInput({
        purpose: "site_login",
        site: "shopee.com.br",
        username: "a@b.com",
        secret: "  ",
      }).ok
    ).toBe(false);
  });

  it("site_login email/código: guarda email+método, código nunca entra", () => {
    const result = validateBotCredentialInput({
      purpose: "site_login",
      site: "shopee.com.br",
      username: "jadiel@exemplo.com",
      secret: "",
      method: "email_code",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.parse(result.input.secret)).toEqual({
        username: "jadiel@exemplo.com",
        password: null,
        method: "email_code",
      });
      expect(result.input.metadata.method).toBe("email_code");
    }
  });

  it("DTO de login: purpose site_login, sem accountHash nem senha", async () => {
    const { siteLoginAccountHash } = await import("../botVault");
    const record = toBotCredentialRecord({
      id: "cred-1",
      userId: "user-1",
      botId: "bot-1",
      site: "https://shopee.com.br",
      label: "Shopee",
      usernameMasked: "j***m",
      purpose: "generic",
      secretEncrypted: "iv:tag:cipher",
      metadata: {
        kind: "site_login",
        origin: "https://shopee.com.br",
        accountHash: siteLoginAccountHash("jadiel@exemplo.com"),
      },
      lastUsedAt: null,
      createdAt: new Date("2026-12-17T00:00:00Z"),
      updatedAt: new Date("2026-12-17T00:00:00Z"),
    } as never);
    expect(record.purpose).toBe("site_login");
    expect(JSON.stringify(record)).not.toContain("accountHash");
    expect(JSON.stringify(record)).not.toContain("iv:tag:cipher");
    // Hash estável por conta normalizada (rotação/lookup).
    expect(siteLoginAccountHash(" Jadiel@Exemplo.com ")).toBe(
      siteLoginAccountHash("jadiel@exemplo.com")
    );
  });

  it("parser descarta linha com senha em metadata e remove accountHash", () => {
    const payload = parseBotVaultBody({
      tableExists: true,
      credentials: [
        {
          id: "1",
          site: "https://shopee.com.br",
          label: "Shopee",
          usernameMasked: "j***m",
          purpose: "site_login",
          metadata: { kind: "site_login", accountHash: "abc" },
          lastUsedAt: null,
          createdAt: "",
          updatedAt: "",
        },
        {
          id: "2",
          site: "https://x.com.br",
          label: "X",
          purpose: "site_login",
          metadata: { kind: "site_login", password: "vazou" },
        },
      ],
    });
    expect(payload.credentials).toHaveLength(1);
    expect(JSON.stringify(payload)).not.toContain("abc");
    expect(JSON.stringify(payload)).not.toContain("vazou");
  });
});

describe("host manual_only nunca guarda login no cofre", () => {
  it("Mercado Livre → MANUAL_ONLY antes de cifrar/salvar", async () => {
    const result = await saveBotCredentialForBot("user-1", "bot-1", {
      site: "https://www.mercadolivre.com.br",
      label: "mercadolivre.com.br",
      username: "jadiel@exemplo.com",
      purpose: "site_login",
      secret: "nao-guardar",
      metadata: { kind: "site_login", origin: "https://www.mercadolivre.com.br", method: "email_password" },
    });
    expect(result).toMatchObject({ ok: false, code: "MANUAL_ONLY" });
  });
});
