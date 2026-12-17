/**
 * Pós-#303: falhas restantes do teste em produção.
 * 1. Balão sem execução: a retomada reusava o prompt de CRIAÇÃO para um
 *    pedido de navegador e o modelo não propunha tool nenhuma.
 * 2. Evidência com título "Loading <url>" (placeholder do Chromium) e
 *    ação falha duplicada na mesma captura.
 */
import { describe, expect, it } from "vitest";
import { buildBrowserEvidence } from "../browserEvidence";
import { buildBrowserAgentSystemPrompt } from "@/lib/chat/buildPrompt";

describe("pós-#303 — prompt do navegador e evidência", () => {
  it("prompt do handoff é de navegador, não de criação", () => {
    const prompt = buildBrowserAgentSystemPrompt();
    expect(prompt).toContain('tool "computer"');
    expect(prompt).toContain("operando o seu navegador");
    expect(prompt).not.toContain("motor de CRIAÇÃO");
    expect(prompt).not.toContain("plano de criação");
  });

  it("título Loading não entra na evidência", () => {
    const evidence = buildBrowserEvidence({
      url: "https://example.com/",
      title: "Loading https://example.com/",
      controller: "human",
      actions: [],
      result: null,
      thumbnail: null,
    });
    expect(evidence.title).toBeNull();
    expect(evidence.summary).toContain("Página https://example.com/");
    expect(evidence.summary).not.toContain("Loading");
  });

  it("ação idêntica consecutiva não duplica na captura", () => {
    const scroll = {
      at: 1,
      kind: "scroll",
      detail: "rolou a página (69px vertical)",
      ok: false,
    };
    const evidence = buildBrowserEvidence({
      url: "https://example.com/",
      title: "Example Domain",
      controller: "human",
      actions: [scroll, { ...scroll, at: 2 }],
      result: null,
      thumbnail: null,
    });
    expect(evidence.actions).toHaveLength(1);
    expect(evidence.summary).toContain("Example Domain");
    expect(evidence.summary.match(/rolou a página/g)).toHaveLength(1);
  });
});
