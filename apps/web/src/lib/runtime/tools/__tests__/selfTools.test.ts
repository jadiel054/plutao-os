import { describe, expect, it } from "vitest";
import {
  runSelfEvolutionTrack,
  runSelfRepoAsk,
  runSelfRepoRisk,
  runSelfResearchRun,
} from "../selfTools";
import { isInternalTool, evaluateInternalTool } from "@/lib/capabilities/registry";

describe("tools self.* — registro de capacidades (fail-closed)", () => {
  it("todas as 9 tools self.* estão registradas como internas", () => {
    const names = [
      "self.repo.refresh",
      "self.repo.query",
      "self.repo.risk",
      "self.repo.ask",
      "self.evolution.status",
      "self.evolution.start",
      "self.evolution.track",
      "self.research.run",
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

describe("self.repo.ask / self.research.run / self.evolution.track — comportamento fail-closed", () => {
  it("self.repo.ask sem pergunta falha com mensagem acionável", async () => {
    const result = await runSelfRepoAsk(JSON.stringify({}), "u1");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("question");
  });

  it("self.repo.ask sem migration aplicada falha honestamente (nunca inventa resposta)", async () => {
    const result = await runSelfRepoAsk(
      JSON.stringify({ question: "como funciona o ciclo de evolução?" }),
      "u1"
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("repo_analysis");
  });

  it("self.research.run sem topic/question falha com mensagem acionável", async () => {
    const result = await runSelfResearchRun(JSON.stringify({ topic: "só o tópico" }), "u1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("question");
      expect(result.error).toContain("topic");
    }
  });

  it("self.evolution.track sem migrations aplicadas falha honestamente (sem estado fictício)", async () => {
    const result = await runSelfEvolutionTrack("{}", "u1");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("evolution_cycles");
  });
});
