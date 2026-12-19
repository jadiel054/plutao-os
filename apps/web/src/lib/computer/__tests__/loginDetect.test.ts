import { describe, expect, it } from "vitest";
import { classifyDomLogin, decideAssistedLogin, isAutomatedLoginForbiddenHost } from "../loginDetect";

describe("F6 detecção de login por DOM", () => {
  it("modal com senha+usuário é login mesmo sem /login na URL", () => {
    expect(classifyDomLogin({ visiblePasswordInputs: 1, visibleUsernameInputs: 1, visibleCodeInputs: 0, hasSubmit: true })).toBe(true);
  });
  it("senha sozinha sem usuário nem submit não dispara", () => {
    expect(classifyDomLogin({ visiblePasswordInputs: 1, visibleUsernameInputs: 0, visibleCodeInputs: 0, hasSubmit: false })).toBe(false);
  });
  it("sem senha, sem código e sem contexto não é login", () => {
    expect(classifyDomLogin({ visiblePasswordInputs: 0, visibleUsernameInputs: 1, visibleCodeInputs: 0, hasSubmit: true })).toBe(false);
  });
  it("etapa OTP sem /login na URL é login (para para humano)", () => {
    expect(classifyDomLogin({ visiblePasswordInputs: 0, visibleUsernameInputs: 0, visibleCodeInputs: 1, hasSubmit: true })).toBe(true);
    expect(classifyDomLogin({ visiblePasswordInputs: 0, visibleUsernameInputs: 0, visibleCodeInputs: 1, hasSubmit: false, hasLoginContext: true })).toBe(true);
  });
  it("etapa só-email com contexto de acesso é login; newsletter não", () => {
    expect(classifyDomLogin({ visiblePasswordInputs: 0, visibleUsernameInputs: 1, visibleCodeInputs: 0, hasSubmit: true, visibleEmailInputs: 1, hasLoginContext: true })).toBe(true);
    expect(classifyDomLogin({ visiblePasswordInputs: 0, visibleUsernameInputs: 1, visibleCodeInputs: 0, hasSubmit: true, visibleEmailInputs: 1, hasLoginContext: false })).toBe(false);
  });
});

describe("F6 decisão do login assistido", () => {
  const base = { pageUrl: "https://shopee.com.br/login", hasVaultLogin: true, method: "email_password" as const, hasMandate: true };
  it("cofre + mandato preenche (reuso sem pedir de novo)", () => {
    expect(decideAssistedLogin(base).action).toBe("fill");
  });
  it("consentimento do card preenche sem mandato", () => {
    expect(decideAssistedLogin({ ...base, hasMandate: false, consentNow: true }).action).toBe("fill");
  });
  it("sem mandato nem consentimento pergunta no card", () => {
    expect(decideAssistedLogin({ ...base, hasMandate: false }).action).toBe("ask_card");
  });
  it("sem cofre pergunta método no card", () => {
    expect(decideAssistedLogin({ ...base, hasVaultLogin: false, method: null }).action).toBe("ask_card");
  });
  it("email/código nunca preenche", () => {
    expect(decideAssistedLogin({ ...base, method: "email_code", consentNow: true }).action).toBe("email_code");
  });
  it("Mercado Livre nunca automatiza, mesmo com mandato+consentimento", () => {
    expect(isAutomatedLoginForbiddenHost("https://www.mercadolivre.com.br/login")).toBe(true);
    expect(decideAssistedLogin({ ...base, pageUrl: "https://www.mercadolivre.com.br/login", consentNow: true }).action).toBe("manual_only");
  });
});
