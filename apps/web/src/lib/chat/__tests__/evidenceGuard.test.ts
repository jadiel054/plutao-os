import { describe, expect, it } from "vitest";
import {
  buildEvidenceSystemBlock,
  buildInventorySummary,
  decideEvidence,
  detectEvidenceRequest,
  hasExecutedRead,
  inventoryActivityStep,
} from "@/lib/chat/evidenceGuard";

const connectors = [
  { provider: "github", displayName: "GitHub", status: "disconnected" },
  { provider: "vercel", displayName: "Vercel", status: "connected" },
  { provider: "neon", displayName: "Neon", status: "disconnected" },
];

describe("trava anti-invenção", () => {
  it("detecta pedido de auditoria de código", () => {
    expect(detectEvidenceRequest("faça uma auditoria do repositório")).toBe("code_audit");
    expect(detectEvidenceRequest("qual a cobertura de testes do projeto?")).toBe("code_audit");
    expect(detectEvidenceRequest("me conta uma piada")).toBeNull();
  });

  it("regressão: auditoria sem leitura executada é recusada sem inventar stack", () => {
    const decision = decideEvidence({
      userText: "faça uma auditoria completa do repositório plutao-os",
      connectors,
      executedTools: [],
      artifactsCount: 0,
      githubConnected: false,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      // O caso real: nada de Express/Supabase/Terraform/Rust inventados.
      for (const invented of ["Express", "Supabase", "Terraform", "Rust"]) {
        expect(decision.refusal).not.toContain(invented);
      }
      expect(decision.refusal).toContain("não verificado");
      expect(decision.refusal).toContain("GitHub não está conectado");
      // Inventário real refletido: Vercel conectada, GitHub/Neon não.
      expect(decision.refusal).toContain("conectadas: Vercel");
      expect(decision.refusal).toContain("GitHub, Neon");
    }
  });

  it("github conectado mas sem leitura executada também recusa, nomeando o passo", () => {
    const decision = decideEvidence({
      userText: "audite o código",
      connectors: connectors.map((c) => (c.provider === "github" ? { ...c, status: "connected" } : c)),
      executedTools: [{ provider: "github", capability: "repos_list", executed: false }],
      artifactsCount: 0,
      githubConnected: true,
    });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.refusal).toContain("nenhuma leitura de arquivo foi executada");
  });

  it("leitura real executada libera a resposta", () => {
    expect(hasExecutedRead([{ provider: "github", capability: "code_search", executed: true }])).toBe(true);
    const decision = decideEvidence({
      userText: "audite o repositório",
      connectors,
      executedTools: [{ provider: "github", capability: "repo_get", executed: true }],
      artifactsCount: 0,
      githubConnected: true,
    });
    expect(decision.allowed).toBe(true);
  });

  it("anexo libera; conversa comum não é afetada", () => {
    expect(
      decideEvidence({ userText: "audite esse código", connectors, executedTools: [], artifactsCount: 1, githubConnected: false }).allowed
    ).toBe(true);
    expect(
      decideEvidence({ userText: "oi, tudo bem?", connectors, executedTools: [], artifactsCount: 0, githubConnected: false }).allowed
    ).toBe(true);
  });

  it("inventário e passo de atividade refletem o estado real", () => {
    const summary = buildInventorySummary(connectors);
    expect(summary.connected).toEqual(["Vercel"]);
    expect(summary.disconnected).toEqual(["GitHub", "Neon"]);
    expect(inventoryActivityStep(connectors)).toContain("1 conectada(s) (Vercel)");
    expect(buildEvidenceSystemBlock(connectors)).toContain("CONECTORES NESTA CONTA");
  });
});
