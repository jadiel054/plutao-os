import { describe, it, expect } from "vitest";
import { NIX_IDENTITY, OPERATOR_GOLDEN_RULE } from "../operating-principles";

describe("operating principles", () => {
  it("exports NIX_IDENTITY with exact agent identity sentence", () => {
    expect(NIX_IDENTITY).toBe("Você é Nix, o operador do Plutão OS, assistente pessoal do usuário.");
  });

  it("OPERATOR_GOLDEN_RULE é a regra de verdade do núcleo único (P1)", () => {
    expect(OPERATOR_GOLDEN_RULE).toContain("Só afirme que fez");
    expect(OPERATOR_GOLDEN_RULE).toContain("releia o que escreveu");
    expect(OPERATOR_GOLDEN_RULE).toContain("arquivo:linha");
    expect(OPERATOR_GOLDEN_RULE).not.toContain("workflows_list");
  });
});
