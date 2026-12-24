import { describe, expect, it } from "vitest";
import { checkDestructiveAction, destructiveAuditLine } from "../destructiveAction";

describe("gate de ação destrutiva no navegador (reforço C)", () => {
  it("excluir sem autorização no objetivo para", () => {
    const check = checkDestructiveAction({
      label: "Excluir produto",
      objective: "liste meus produtos na Kiwify",
    });
    expect(check.destructive).toBe(true);
    expect(check.authorized).toBe(false);
    expect(check.kind).toBe("exclusão");
  });

  it("publicar autorizado explicitamente passa e audita", () => {
    const check = checkDestructiveAction({
      label: "Publicar",
      objective: "publique o produto na Kiwify",
    });
    expect(check.destructive).toBe(true);
    expect(check.authorized).toBe(true);
    const explicit = checkDestructiveAction({
      label: "Publicar",
      objective: "quero publicar o produto na Kiwify",
    });
    expect(explicit.authorized).toBe(true);
    const line = destructiveAuditLine({
      kind: "publicação",
      label: "Publicar",
      pageUrl: "https://dashboard.kiwify.com.br/products/1",
      botId: "bot-1",
    });
    expect(line).toContain("Auditoria");
    expect(line).not.toContain("senha");
  });

  it("ação comum não é destrutiva", () => {
    expect(
      checkDestructiveAction({ label: "Login", objective: "faça login" }).destructive
    ).toBe(false);
    expect(
      checkDestructiveAction({ label: "Meus produtos", objective: "liste" }).destructive
    ).toBe(false);
  });
});

describe("gate destrutivo sem regex frágil (PR-6)", () => {
  it("negação no objetivo nunca autoriza", () => {
    for (const objective of [
      "não pague nada, só liste",
      "nunca exclua produtos",
      "sem publicar, só prepare",
      "não quero que você envie",
    ]) {
      const label = objective.includes("pague")
        ? "Pagar"
        : objective.includes("exclua")
          ? "Excluir"
          : objective.includes("publicar")
            ? "Publicar"
            : "Enviar";
      const check = checkDestructiveAction({ label, objective });
      expect(check.destructive).toBe(true);
      expect(check.authorized).toBe(false);
    }
  });

  it("sinônimos de efeito final param", () => {
    for (const label of ["Confirmar pedido", "Assinar", "Concluir compra", "Ativar plano", "Apagar dados", "Revogar acesso"]) {
      const check = checkDestructiveAction({ label, objective: "veja minha conta" });
      expect(check.destructive).toBe(true);
      expect(check.authorized).toBe(false);
    }
  });

  it("afirmativo do mesmo tipo autoriza; genérico não", () => {
    expect(checkDestructiveAction({ label: "Confirmar pedido", objective: "confirme o pedido" }).authorized).toBe(true);
    expect(checkDestructiveAction({ label: "Confirmar pedido", objective: "quero confirmar pedido agora" }).authorized).toBe(true);
    expect(checkDestructiveAction({ label: "Pagar", objective: "faça tudo que precisar" }).authorized).toBe(false);
    expect(checkDestructiveAction({ label: "Publicar", objective: "não exclua nada, mas publique o produto" }).authorized).toBe(true);
  });
});
