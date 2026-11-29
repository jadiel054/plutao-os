/**
 * Validação de caminhos do workspace do bot (0037).
 *
 * Garantias fail-closed: sem traversal, sem caminho absoluto, sem barra
 * invertida, sem segmentos `.`/`..` — a superfície de escape do workspace
 * fica bloqueada antes de tocar o banco.
 */
import { describe, expect, it } from "vitest";
import { WORKSPACE_LIMITS, sanitizeWorkspacePath } from "../workspaceFiles";

describe("sanitizeWorkspacePath", () => {
  it("aceita caminhos relativos simples e com subpastas", () => {
    expect(sanitizeWorkspacePath("relatorio.md")).toBe("relatorio.md");
    expect(sanitizeWorkspacePath("campanhas/2024/plano.txt")).toBe("campanhas/2024/plano.txt");
    expect(sanitizeWorkspacePath("  notas.md  ")).toBe("notas.md");
  });

  it("recusa traversal e caminhos absolutos", () => {
    expect(sanitizeWorkspacePath("../segredos")).toBeNull();
    expect(sanitizeWorkspacePath("a/../../b")).toBeNull();
    expect(sanitizeWorkspacePath("/etc/passwd")).toBeNull();
    expect(sanitizeWorkspacePath("~/arquivo")).toBeNull();
    expect(sanitizeWorkspacePath("a\\b")).toBeNull();
    expect(sanitizeWorkspacePath("a\0b")).toBeNull();
  });

  it("recusa segmentos '.' e '..' mesmo disfarçados", () => {
    expect(sanitizeWorkspacePath("./arquivo")).toBeNull();
    expect(sanitizeWorkspacePath("a/./b")).toBeNull();
    expect(sanitizeWorkspacePath("a//b")).toBe("a/b");
    expect(sanitizeWorkspacePath(".../arquivo")).toBeNull();
  });

  it("recusa tipos errados, vazio e excesso de tamanho", () => {
    expect(sanitizeWorkspacePath(null)).toBeNull();
    expect(sanitizeWorkspacePath(42)).toBeNull();
    expect(sanitizeWorkspacePath("")).toBeNull();
    expect(sanitizeWorkspacePath("a".repeat(WORKSPACE_LIMITS.maxPathLength + 1))).toBeNull();
  });
});

describe("WORKSPACE_LIMITS", () => {
  it("define teto de arquivos e tamanho por arquivo", () => {
    expect(WORKSPACE_LIMITS.maxFiles).toBeGreaterThan(0);
    expect(WORKSPACE_LIMITS.maxFileBytes).toBeGreaterThan(0);
  });
});
