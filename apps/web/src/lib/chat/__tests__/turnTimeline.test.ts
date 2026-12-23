import { describe, expect, it } from "vitest";
import {
  appendReasoningStep,
  deriveTimelineReasoning,
  mergeDoneSteps,
  normalizeLoadedSteps,
  normalizeLoadedTrace,
  upsertToolResult,
  type TimelineStep,
} from "../turnTimeline";

const browserReasoning: TimelineStep = {
  type: "reasoning",
  reasoning: { id: "browser-0", index: 0, text: "Abrindo o site no navegador…" },
};

describe("turnTimeline — eventos reais action/observation", () => {
  it("tool_result órfão do navegador vira passo, não é descartado", () => {
    const steps = upsertToolResult([browserReasoning], {
      id: "browser-step-1",
      provider: "computer",
      capability: "browser.open",
      status: "success",
      summaryOutput: "Abri a Kiwify e li a tela de login.",
    });
    expect(steps).toHaveLength(2);
    const tool = steps[1];
    expect(tool.type).toBe("tool_call");
    if (tool.type === "tool_call") {
      expect(tool.toolCall.status).toBe("ok"); // success normalizado
      expect(tool.toolCall.summaryOutput).toContain("Kiwify");
    }
  });

  it("tool_result atualiza o tool_call aberto sem duplicar", () => {
    const open: TimelineStep[] = [
      {
        type: "tool_call",
        toolCall: { id: "t1", provider: "github", capability: "repos_list", status: "executing" },
      },
    ];
    const steps = upsertToolResult(open, { id: "t1", status: "ok", summaryOutput: "3 repos" });
    expect(steps).toHaveLength(1);
    if (steps[0].type === "tool_call") expect(steps[0].toolCall.status).toBe("ok");
  });

  it("done.steps string[] (navegador) entra na timeline sem apagar o vivo", () => {
    const live = upsertToolResult([browserReasoning], {
      id: "browser-step-1",
      provider: "computer",
      capability: "browser.open",
      status: "success",
      summaryOutput: "Abri a Kiwify e li a tela de login.",
    });
    const merged = mergeDoneSteps(live, [
      "Abrindo o site no navegador…",
      "Abri a Kiwify e li a tela de login.",
      "Parei no login aguardando o card seguro.",
    ]);
    const texts = deriveTimelineReasoning(merged).map((s) => s.text);
    expect(texts).toContain("Abri a Kiwify e li a tela de login.");
    expect(texts).toContain("Parei no login aguardando o card seguro.");
    // Sem duplicar o que já estava exibido.
    expect(texts.filter((t) => t.includes("Abrindo o site"))).toHaveLength(1);
  });

  it("done.steps vazio/inválido mantém a timeline viva", () => {
    expect(mergeDoneSteps([browserReasoning], [])).toHaveLength(1);
    expect(mergeDoneSteps([browserReasoning], undefined)).toHaveLength(1);
    expect(mergeDoneSteps([browserReasoning], [{ lixo: true }])).toHaveLength(1);
  });

  it("reasoning duplicado (mesmo id ou texto) não repete", () => {
    const once = appendReasoningStep([], browserReasoning.type === "reasoning" ? browserReasoning.reasoning : { id: "x", index: 0, text: "x" });
    const twice = appendReasoningStep(once, { id: "outro", index: 1, text: "Abrindo o site no navegador…" });
    expect(twice).toHaveLength(1);
  });

  it("timeline junta reasoning + observação real, na ordem, sem repetir", () => {
    const steps: TimelineStep[] = [
      { type: "reasoning", reasoning: { id: "r1", index: 0, text: "Vou abrir a Kiwify." } },
      {
        type: "tool_call",
        toolCall: {
          id: "b1",
          provider: "computer",
          capability: "browser.open",
          status: "ok",
          summaryOutput: "Tela de login da Kiwify lida.",
        },
      },
      { type: "reasoning", reasoning: { id: "r2", index: 1, text: "Tela de login da Kiwify lida." } },
    ];
    expect(deriveTimelineReasoning(steps).map((s) => s.text)).toEqual([
      "Vou abrir a Kiwify.",
      "Tela de login da Kiwify lida.",
    ]);
  });

  it("histórico legado malformado do bot não derruba o chat (crash /chat?bot=)", () => {
    // Formas que lançavam no render: steps não-array, entrada null,
    // toolCall sem capability, summaryOutput/reasoning não-string.
    expect(normalizeLoadedSteps({ lixo: true })).toBeUndefined();
    expect(normalizeLoadedSteps("texto")).toBeUndefined();
    expect(normalizeLoadedSteps([null, { type: "tool_call", toolCall: null }])).toBeUndefined();
    const steps = normalizeLoadedSteps([
      { type: "reasoning", reasoning: { text: 42 } },
      { type: "tool_call", toolCall: { id: "t1", summaryOutput: { cru: true } } },
      { type: "reasoning", reasoning: { id: "r1", index: 0, text: "Li a tela." } },
    ]);
    expect(steps).toHaveLength(2);
    const tool = steps?.[0];
    if (tool?.type === "tool_call") {
      expect(tool.toolCall.capability).toBe("browser_step");
      expect(tool.toolCall.provider).toBe("computer");
      expect(tool.toolCall.summaryOutput).toBeUndefined();
    }
    expect(() => deriveTimelineReasoning(steps)).not.toThrow();
    expect(normalizeLoadedTrace({ toolCalls: "x" })).toBeUndefined();
    expect(normalizeLoadedTrace({ toolCalls: [null, { capability: 7 }] })?.toolCalls).toHaveLength(1);
  });

  it("passo bem-formado que já passava continua intacto", () => {
    const steps = normalizeLoadedSteps([
      {
        type: "tool_call",
        toolCall: {
          id: "b1",
          provider: "computer",
          capability: "browser.open",
          status: "success",
          summaryOutput: "Tela lida.",
        },
      },
    ]);
    const tool = steps?.[0];
    expect(tool?.type).toBe("tool_call");
    if (tool?.type === "tool_call") {
      expect(tool.toolCall.capability).toBe("browser.open");
      expect(tool.toolCall.status).toBe("ok");
      expect(tool.toolCall.summaryOutput).toBe("Tela lida.");
    }
  });
});
