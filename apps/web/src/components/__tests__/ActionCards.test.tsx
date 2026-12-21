// @vitest-environment jsdom
/**
 * ActionCards — formatPayload nunca despeja JSON/dump na tela
 * (restos 347): model/org/organization/modelId/orgId/providerId são
 * internos; evidência legível vira prosa; dump sem prosa volta vazio
 * para o resumo da operação aparecer.
 */
import { describe, expect, it } from "vitest";
import { formatPayload } from "@/components/chat/ActionCards";

describe("formatPayload — nunca JSON na tela", () => {
  it("dump model/org (objeto e string) volta vazio, sem vazar valor", () => {
    const dump = {
      model: "gpt-oss-120b",
      org: "org_123",
      organization: "acme",
      modelId: "m-1",
      orgId: "o-1",
      providerId: "p-1",
    };
    expect(formatPayload(dump)).toBe("");
    expect(formatPayload(JSON.stringify(dump))).toBe("");
  });

  it("JSON legítimo de payload de tool também não vai cru", () => {
    expect(formatPayload({ path: "index.html", content: "<h1>oi</h1>" })).toBe("");
    expect(formatPayload('{"nome":"Ana","idade":30}')).toBe("");
  });

  it("evidência legível vira prosa; texto simples humanizado fica", () => {
    const evidence = formatPayload({
      title: "Wikipédia",
      url: "https://pt.wikipedia.org/",
      extract: "Enciclopédia livre.",
    });
    expect(evidence).toContain("Wikipédia");
    expect(evidence).not.toContain("{");
    expect(formatPayload("clicou em Entrar no computador do bot")).toBe(
      "clicou em Entrar no navegador"
    );
    expect(formatPayload(null)).toBe("");
    expect(formatPayload(undefined)).toBe("");
  });
});
