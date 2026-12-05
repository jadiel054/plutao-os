import { describe, expect, it } from "vitest";
import { selfEvolutionEnabled } from "../flags";

describe("selfEvolutionEnabled — flag mestra da autoevolução (item 5)", () => {
  it("default OFF: sem a variável, o cron periódico NÃO roda", () => {
    expect(selfEvolutionEnabled({})).toBe(false);
  });

  it("somente NIX_SELF_EVOLUTION_ENABLED=1 habilita", () => {
    expect(selfEvolutionEnabled({ NIX_SELF_EVOLUTION_ENABLED: "1" })).toBe(true);
  });

  it("valores diferentes de '1' NÃO habilitam (opt-in estrito)", () => {
    for (const v of ["0", "true", "yes", "on", ""]) {
      expect(selfEvolutionEnabled({ NIX_SELF_EVOLUTION_ENABLED: v })).toBe(false);
    }
  });
});
