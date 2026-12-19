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
