import { describe, expect, it } from "vitest";
import { verifyDefinitionOfDone as verifyDefinitionOfDoneRaw } from "../dod";

function verifyDefinitionOfDone(input: Parameters<typeof verifyDefinitionOfDoneRaw>[0]) {
  return verifyDefinitionOfDoneRaw({
    ...input,
    evidence: input.evidence.map((item) =>
      item.type === "tool_result" ? { ...item, producer: "runtime_executor" } : item
    ),
  });
}

describe("Definition of Done for execution evidence", () => {
  const base = {
    objective: "Listar os repositórios do GitHub",
    definitionOfDone: "repos_list",
  };

  it("does not pass with only a tool error", () => {
    const result = verifyDefinitionOfDone({
      ...base,
      evidence: [
        {
          id: "ev-error",
          type: "tool_error",
          source: "tool_dispatcher",
          content: "tool:github error: GitHub não conectado",
        },
      ],
    });

    expect(result.passed).toBe(false);
    expect(result.checks.find((check) => check.id === "has_tool_result")?.passed).toBe(false);
  });

  it("passes the tool-result gate with a successful GitHub read", () => {
    const result = verifyDefinitionOfDone({
      ...base,
      evidence: [
        {
          id: "ev-model",
          type: "model_step",
          source: "model:plutao-primary",
          content: "Vou listar os repositórios.",
        },
        {
          id: "ev-tool",
          type: "tool_result",
          source: "tool_dispatcher",
          content: "tool:github → repos_list (1):\n- jadiel054/plutao-os (public) · main",
        },
      ],
    });

    expect(result.passed).toBe(true);
    expect(result.checks.find((check) => check.id === "has_tool_result")?.passed).toBe(true);
  });

  it("does not treat a model-only response as a completed tool mission", () => {
    const result = verifyDefinitionOfDone({
      ...base,
      evidence: [
        {
          id: "ev-model",
          type: "model_step",
          source: "model:plutao-primary",
          content: "A missão está concluída.",
        },
      ],
    });

    expect(result.passed).toBe(false);
  });

  it("passes when the mission delivered its artifact despite a prose DoD (production: Página de Teste Café)", () => {
    // O DoD padrão das missões criadas no chat é uma frase em prosa; ela
    // nunca aparece literalmente no JSON de tool_result. Antes, o check
    // explicit_dod reprovava a missão (tokens 0/1) mesmo com o artefato
    // gerado — falso-negativo que mandava a missão para CORRECTING/FAILED.
    const result = verifyDefinitionOfDone({
      objective:
        "Crie um sistema de teste bem simples chamado 'Página de Teste Café': uma página única (one-page site) com um título, um parágrafo curto e um botão. Execute como missão e entregue a página pronta.",
      definitionOfDone: "Artefato solicitado entregue e verificado com evidências reais.",
      evidence: [
        {
          id: "ev-model",
          type: "model_step",
          source: "model:plutao-primary",
          content: "Vou gerar a página e exportar como HTML.",
        },
        {
          id: "ev-tool",
          type: "tool_result",
          source: "tool_dispatcher",
          content:
            'tool:files.export_html → {"path":"exports/pagina-teste-cafe.html","sizeBytes":1732,"format":"html"}',
        },
      ],
    });

    expect(result.passed).toBe(true);
    expect(result.checks.find((check) => check.id === "explicit_dod")?.passed).toBe(true);
  });

  it("still enforces a literal DoD keyword when the evidence does not contain it", () => {
    const result = verifyDefinitionOfDone({
      ...base,
      evidence: [
        {
          id: "ev-tool",
          type: "tool_result",
          source: "tool_dispatcher",
          content: "tool:github → (0):\n(nada encontrado)",
        },
      ],
    });

    expect(result.passed).toBe(false);
    expect(result.checks.find((check) => check.id === "explicit_dod")?.passed).toBe(false);
  });

  it("enforces a path literal from the DoD only when it is missing from the evidence", () => {
    const withPath = verifyDefinitionOfDone({
      objective: "Entregar a página pronta",
      definitionOfDone: "Entregar exports/relatorio.html pronto",
      evidence: [
        {
          id: "ev-tool",
          type: "tool_result",
          source: "tool_dispatcher",
          content:
            'tool:files.export_html → {"path":"exports/relatorio.html","sizeBytes":900,"format":"html"}',
        },
      ],
    });
    expect(withPath.checks.find((check) => check.id === "explicit_dod")?.passed).toBe(true);

    const withoutPath = verifyDefinitionOfDone({
      objective: "Entregar a página pronta",
      definitionOfDone: "Entregar exports/relatorio.html pronto",
      evidence: [
        {
          id: "ev-tool",
          type: "tool_result",
          source: "tool_dispatcher",
          content:
            'tool:files.export_html → {"path":"exports/outra-pagina.html","sizeBytes":900,"format":"html"}',
        },
      ],
    });
    expect(withoutPath.checks.find((check) => check.id === "explicit_dod")?.passed).toBe(false);
  });
});

describe("DoD provenance", () => {
  it("does not count a client-labeled tool_result without server producer provenance", () => {
    const result = verifyDefinitionOfDoneRaw({
      objective: "Listar repositórios do GitHub",
      definitionOfDone: "repos_list",
      evidence: [
        {
          id: "forged-result",
          type: "tool_result",
          source: "tool_dispatcher",
          producer: "user",
          content: "tool:github → repos_list (1): jadiel054/plutao-os",
        },
      ],
    });

    expect(result.passed).toBe(false);
    expect(result.checks.find((check) => check.id === "has_tool_result")?.passed).toBe(false);
    expect(result.checks.find((check) => check.id === "generic_tool_progress")?.passed).toBe(false);
  });

  it("accepts a result explicitly produced by the runtime executor", () => {
    const result = verifyDefinitionOfDoneRaw({
      objective: "Listar repositórios do GitHub",
      definitionOfDone: "repos_list",
      evidence: [
        {
          id: "trusted-result",
          type: "tool_result",
          source: "tool_dispatcher",
          producer: "runtime_executor",
          content: "tool:github → repos_list (1): jadiel054/plutao-os",
        },
      ],
    });

    expect(result.passed).toBe(true);
    expect(result.checks.find((check) => check.id === "has_tool_result")?.passed).toBe(true);
  });
});

describe("DoD com evidência de efeito (PR-6)", () => {
  it("model_step sozinho não fecha missão genérica", () => {
    const result = verifyDefinitionOfDone({
      objective: "Pesquisar concorrentes",
      definitionOfDone: "Relatório entregue",
      evidence: [{ type: "model_step", source: "model", content: "Pesquisei e entreguei." }],
    });
    expect(result.passed).toBe(false);
  });

  it("proposta de escrita do modelo não é efeito", () => {
    const result = verifyDefinitionOfDone({
      objective: "arquivo notes/x.txt com o texto exatamente: FOO",
      definitionOfDone: "notes/x.txt",
      evidence: [
        {
          type: "model_step",
          source: "model",
          content: '{"tool":"filesystem","input":"{\\"action\\":\\"write\\",\\"payload\\":{\\"path\\":\\"notes/x.txt\\",\\"content\\":\\"FOO\\"}}"}',
        },
      ],
    });
    expect(result.passed).toBe(false);
    expect(result.checks.find((c) => c.id === "content_match")?.passed).toBe(false);
  });

  it("50% dos literais não basta; todos presentes passa", () => {
    const half = verifyDefinitionOfDone({
      objective: "Entregar relatório",
      definitionOfDone: "exports/a.html; exports/b.html",
      evidence: [
        { type: "tool_result", source: "tool_dispatcher", content: 'tool:files.export_html → {"path":"exports/a.html","sizeBytes":10}' },
      ],
    });
    expect(half.checks.find((c) => c.id === "explicit_dod")?.passed).toBe(false);
    const full = verifyDefinitionOfDone({
      objective: "Entregar relatório",
      definitionOfDone: "exports/a.html; exports/b.html",
      evidence: [
        { type: "tool_result", source: "tool_dispatcher", content: 'tool:files.export_html → {"path":"exports/a.html","sizeBytes":10}' },
        { type: "tool_result", source: "tool_dispatcher", content: 'tool:files.export_html → {"path":"exports/b.html","sizeBytes":10}' },
      ],
    });
    expect(full.passed).toBe(true);
  });
});
