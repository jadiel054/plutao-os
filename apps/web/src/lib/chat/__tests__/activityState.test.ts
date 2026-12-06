import { describe, expect, it } from "vitest";
import { deriveAgentActivity } from "../activityState";

describe("deriveAgentActivity", () => {
  it("retorna null quando nao ha execucao nem conteudo", () => {
    expect(deriveAgentActivity([], false, false)).toBeNull();
  });

  it("deriva Trabalhando quando em streaming sem conteudo nem raciocinio", () => {
    expect(deriveAgentActivity([], true, false)?.label).toBe("Trabalhando…");
  });

  it("deriva Gerando resposta quando em streaming com conteudo", () => {
    expect(deriveAgentActivity([], true, true)?.label).toBe("Gerando resposta");
  });

  it("exibe o passo de raciocinio real do modelo durante o streaming", () => {
    const activity = deriveAgentActivity([], true, false, "Verificando memória do usuário");
    expect(activity?.label).toBe("Verificando memória do usuário");
  });

  it("nao inventa passo de raciocinio quando ja ha conteudo sendo gerado", () => {
    const activity = deriveAgentActivity([], true, true, "Verificando memória do usuário");
    expect(activity?.label).toBe("Gerando resposta");
  });

  it("prioriza Aguardando autorizacao (GATE_PENDING)", () => {
    const activity = deriveAgentActivity(
      [{ provider: "github", status: "executing" }, { provider: "vercel", status: "GATE_PENDING" }],
      true,
      false,
    );
    expect(activity?.label).toBe("Aguardando autorização");
    expect(activity?.detail).toBe("vercel");
  });

  it("deriva Executando ferramentas quando ha tool call em execucao sem capability", () => {
    const activity = deriveAgentActivity([{ provider: "neon", status: "executing" }], true, true);
    expect(activity?.label).toBe("Executando ferramentas");
    expect(activity?.detail).toBe("neon");
  });

  it("deriva Lendo arquivos para tool call de leitura em execucao", () => {
    const activity = deriveAgentActivity(
      [{ provider: "github", status: "executing", capability: "github.code_search" }],
      true,
      false,
    );
    expect(activity?.label).toBe("Lendo arquivos");
    expect(activity?.detail).toBe("github");
  });

  it("deriva Verificando memoria para tool call de memoria em execucao", () => {
    const activity = deriveAgentActivity(
      [{ provider: "nix", status: "executing", capability: "memory.search" }],
      true,
      false,
    );
    expect(activity?.label).toBe("Verificando memória");
  });

  it("deriva Falhou quando ha erro", () => {
    const activity = deriveAgentActivity([{ provider: "neon", status: "failed" }], false, true);
    expect(activity?.label).toBe("Falhou");
  });

  it("deriva Concluido quando tool calls terminaram com conteudo", () => {
    expect(deriveAgentActivity([{ provider: "github", status: "ok" }], false, true)?.label).toBe("Concluído");
  });
});
