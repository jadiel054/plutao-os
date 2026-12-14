import { describe, expect, it } from "vitest";
import {
  checkEmailCode,
  emailCodeMatches,
  generateEmailCode,
  hashEmailCode,
  isMissingEmailCodesTable,
  EMAIL_CODE_MAX_ATTEMPTS,
} from "../emailCode";
import { parseLastAccessMethod } from "../lastAccess";

describe("código por e-mail", () => {
  it("gera sempre 6 dígitos", () => {
    for (let i = 0; i < 50; i++) {
      expect(generateEmailCode()).toMatch(/^\d{6}$/);
    }
  });

  it("persiste só hash e confere sem texto puro", () => {
    const hash = hashEmailCode("Pessoa@Test.app", "login", "123456");
    expect(hash).not.toContain("123456");
    expect(emailCodeMatches("pessoa@test.app", "login", "123456", hash)).toBe(true);
    expect(emailCodeMatches("pessoa@test.app", "login", "654321", hash)).toBe(false);
    // Hash é amarrado à finalidade: código de login não confirma cadastro.
    expect(emailCodeMatches("pessoa@test.app", "confirm", "123456", hash)).toBe(false);
  });

  it("expira, limita tentativas e é de uso único", () => {
    const now = new Date("2026-12-14T03:00:00Z");
    const base = {
      attempts: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      usedAt: null,
    };
    expect(checkEmailCode(base, true, now)).toEqual({ ok: true });
    expect(checkEmailCode({ ...base, usedAt: now }, true, now)).toEqual({
      ok: false,
      reason: "used",
    });
    expect(
      checkEmailCode({ ...base, expiresAt: new Date(now.getTime() - 1) }, true, now)
    ).toEqual({ ok: false, reason: "expired" });
    expect(
      checkEmailCode({ ...base, attempts: EMAIL_CODE_MAX_ATTEMPTS }, true, now)
    ).toEqual({ ok: false, reason: "too_many_attempts" });
    expect(checkEmailCode(base, false, now)).toEqual({ ok: false, reason: "mismatch" });
  });

  it("reconhece tabela ainda não aplicada sem mascarar outros erros", () => {
    expect(
      isMissingEmailCodesTable(new Error('relation "email_codes" does not exist'))
    ).toBe(true);
    expect(isMissingEmailCodesTable(new Error("connection timeout"))).toBe(false);
  });
});

describe("último acesso", () => {
  it("aceita só métodos conhecidos", () => {
    expect(parseLastAccessMethod("google")).toBe("google");
    expect(parseLastAccessMethod("code")).toBe("code");
    expect(parseLastAccessMethod("senha123")).toBeNull();
    expect(parseLastAccessMethod(null)).toBeNull();
  });
});
