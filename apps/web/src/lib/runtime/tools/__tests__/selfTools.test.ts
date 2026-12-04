import { describe, expect, it } from "vitest";
import { runSelfRepoRisk } from "../selfTools";
import { isInternalTool, evaluateInternalTool } from "@/lib/capabilities/registry";

describe("tools self.* — registro de capacidades (fail-closed)", () => {
  it("todas as 6 tools self.* estão registradas como internas", () => {
    const names = [
      "self.repo.refresh",
      "self.repo.query",
      "self.repo.risk",
      "self.evolution.status",
      "self.evolution.start",
      "self.supervision.report",
    ];
    for (const name of names) {
      expect(isInternalTool(name), name).toBe(true);
      expect(evaluateInternalTool(name)).toEqual({ allowed: true });
    }
  });

  it("tool self.* inexistente é recusada (fail-closed)", () => {
    expect(isInternalTool("self.danger")).toBe(false);
    expect(evaluateInternalTool("self.danger").allowed).toBe(false);
  });
});

describe("self.repo.risk — classificação determinística de planos", () => {
  it("plano com caminho crítico exige autorização explícita na saída", async () => {
    const result = await runSelfRepoRisk(
      JSON.stringify({ paths: ["docs/a.md", "apps/web/src/lib/connectors/crypto.ts"] })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output).toContain("CRITICAL");
    expect(result.output).toContain("autorização explícita");
    expect(result.output).toContain("[critical] apps/web/src/lib/connectors/crypto.ts");
    expect(result.output).toContain("[normal] docs/a.md");
  });

  it("plano relevante orienta isolamento via branch/PR", async () => {
    const result = await runSelfRepoRisk(
      JSON.stringify({ paths: ["apps/web/src/lib/evolution/cycle.ts"] })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output).toContain("RELEVANT");
    expect(result.output).toContain("branch/PR");
  });

  it("entrada inválida falha com mensagem acionável", async () => {
    const empty = await runSelfRepoRisk("{}");
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.error).toContain("paths");
    }
    const bad = await runSelfRepoRisk("not-json");
    expect(bad.ok).toBe(false);
  });
});
