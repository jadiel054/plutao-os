import { describe, expect, it } from "vitest";
import { detectSocialGreeting, greetingReplyPrefix } from "../socialGreeting";

describe("P3 — parte social da mensagem", () => {
  it('reconhece "como você tá?" e "dormiu bem?" (prova pós-P1)', () => {
    const greeting = detectSocialGreeting("E aí, Nix! Como você tá? Dormiu bem?");
    expect(greeting?.asksHow).toBe(true);
    expect(greeting?.asksSlept).toBe(true);
  });

  it("responde ao sono com limite honesto, sem fingir que dormiu", () => {
    const prefix = greetingReplyPrefix("Boa madrugada! Como você tá? Dormiu bem?");
    expect(prefix).toContain("Boa madrugada!");
    expect(prefix).toContain("Eu não durmo");
    expect(prefix).toContain("e você, dormiu bem?");
  });

  it("mantém o comportamento anterior para saudação simples", () => {
    expect(greetingReplyPrefix("Olá, boa noite! Troque meu avatar")).toBe("Boa noite! ");
    expect(detectSocialGreeting("crie um site para mim")).toBeNull();
    expect(greetingReplyPrefix("crie um site para mim")).toBe("");
  });
});
