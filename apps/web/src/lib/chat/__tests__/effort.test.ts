import { describe, expect, it } from "vitest";
import {
  EFFORT_CONFIG,
  EFFORT_LEVELS,
  buildEffortSystemBlock,
  buildPreAnalysisPrompt,
  effortActivityStep,
  resolveEffort,
} from "@/lib/chat/effort";
import { completionParamsForModel } from "@/lib/runtime/model/client";

describe("esforço muda o trabalho real (Baixo/Médio/Alto/Máx)", () => {
  it("são exatamente quatro níveis, na ordem", () => {
    expect(EFFORT_LEVELS).toEqual(["baixo", "medio", "alto", "max"]);
  });

  it("resolve corpo > preferência > médio; 'extra' legado vira alto", () => {
    expect(resolveEffort("alto", "baixo").level).toBe("alto");
    expect(resolveEffort(undefined, "max").level).toBe("max");
    expect(resolveEffort("extra", null).level).toBe("alto");
    expect(resolveEffort("inventado", null).level).toBe("medio");
  });

  it("níveis crescem em contexto, tokens e análise prévia", () => {
    for (let i = 1; i < EFFORT_LEVELS.length; i += 1) {
      const prev = EFFORT_CONFIG[EFFORT_LEVELS[i - 1]];
      const next = EFFORT_CONFIG[EFFORT_LEVELS[i]];
      expect(next.historyMessages).toBeGreaterThan(prev.historyMessages);
      expect(next.maxCompletionTokens).toBeGreaterThan(prev.maxCompletionTokens);
    }
    expect(EFFORT_CONFIG.baixo.preAnalysis).toBe(false);
    expect(EFFORT_CONFIG.medio.preAnalysis).toBe(false);
    expect(EFFORT_CONFIG.alto.preAnalysis).toBe(true);
    expect(EFFORT_CONFIG.max.preAnalysis).toBe(true);
    expect(EFFORT_CONFIG.max.preAnalysisTokens).toBeGreaterThan(
      EFFORT_CONFIG.alto.preAnalysisTokens
    );
    expect(EFFORT_CONFIG.baixo.reasoningEffort).toBe("low");
    expect(EFFORT_CONFIG.alto.reasoningEffort).toBe("medium");
    expect(EFFORT_CONFIG.max.reasoningEffort).toBe("high");
  });

  it("teto e reasoning_effort chegam ao provedor (gpt-oss e demais)", () => {
    expect(
      completionParamsForModel(
        "openai/gpt-oss-120b",
        EFFORT_CONFIG.max.maxCompletionTokens,
        EFFORT_CONFIG.max.reasoningEffort
      )
    ).toEqual({ max_completion_tokens: 8192, reasoning_effort: "high" });
    // Fora do gpt-oss o teto do esforço também vale (não trava em 1024).
    expect(
      completionParamsForModel("grok-4.6", EFFORT_CONFIG.baixo.maxCompletionTokens)
    ).toEqual({ max_tokens: 1536 });
    // Sem teto explícito, comportamento histórico preservado.
    expect(completionParamsForModel("grok-4.6")).toEqual({ max_tokens: 1024 });
    expect(completionParamsForModel("openai/gpt-oss-20b")).toEqual({
      max_completion_tokens: 4096,
      reasoning_effort: "low",
    });
  });

  it("passo exibido reflete o que rodou, inclusive falha da análise", () => {
    expect(
      effortActivityStep(EFFORT_CONFIG.alto, { historyUsed: 16, preAnalysis: "ran" })
    ).toContain("análise prévia");
    expect(
      effortActivityStep(EFFORT_CONFIG.alto, { historyUsed: 16, preAnalysis: "failed" })
    ).toContain("falhou");
    // Sem narrar configuração: nível/contexto fora do passo exibido.
    for (const level of ["baixo", "medio", "alto", "max"] as const) {
      const step = effortActivityStep(EFFORT_CONFIG[level], {
        historyUsed: 10,
        preAnalysis: "skipped",
      });
      expect(step, level).not.toMatch(/esforço|pensamento equilibrado|mensagens de contexto/i);
    }
    expect(buildEffortSystemBlock(EFFORT_CONFIG.medio)).toContain(
      "Não narre esta configuração"
    );
    expect(buildEffortSystemBlock(EFFORT_CONFIG.baixo)).toContain("direto e curto");
    expect(buildPreAnalysisPrompt(EFFORT_CONFIG.max, "oi")).toContain("autocrítica");
  });
});
