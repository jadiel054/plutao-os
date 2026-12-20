import { describe, expect, it } from "vitest";
import { buildConnectedConnectorSummary } from "../connectorSummary";
import { buildBrowserAgentSystemPrompt } from "../buildPrompt";
import { shortUrlForDisplay, shortenUrlsInText } from "../shortUrl";

const KIWIFY = {
  displayName: "Kiwify",
  provider: "mcp:kiwify",
  status: "connected",
  capabilities: Array.from({ length: 135 }, (_, i) => ({ name: `tool_${i}` })),
};

describe("buildConnectedConnectorSummary (bateria 2026-12-20)", () => {
  it("MCP conectado entra compacto: nome, contagem, poucos exemplos", () => {
    const summary = buildConnectedConnectorSummary([
      KIWIFY,
      { displayName: "GitHub", provider: "github", status: "disconnected", capabilities: [] },
    ]);
    expect(summary).toContain("Kiwify (MCP, 135 ferramentas)");
    expect(summary).toContain("+129 outras");
    expect(summary).not.toContain("GitHub");
    expect(summary).not.toContain("tool_134");
  });

  it("sem conectado, resumo vazio (sem seção no prompt)", () => {
    expect(buildConnectedConnectorSummary([])).toBe("");
    expect(buildConnectedConnectorSummary(null)).toBe("");
    expect(
      buildConnectedConnectorSummary([
        { displayName: "Kiwify", provider: "mcp:kiwify", status: "disconnected" },
      ])
    ).toBe("");
  });
});

describe("buildBrowserAgentSystemPrompt — conector na narrativa", () => {
  it("com resumo: oferece rota do conector sem prometer execução MCP", () => {
    const prompt = buildBrowserAgentSystemPrompt(
      undefined,
      buildConnectedConnectorSummary([KIWIFY])
    );
    expect(prompt).toContain("CONECTORES CONECTADOS NA CONTA");
    expect(prompt).toContain("Kiwify (MCP, 135 ferramentas)");
    expect(prompt).toContain("NÃO pediu navegador/site/login");
    expect(prompt).toContain("ofereça a rota do conector");
    expect(prompt).toContain("NÃO executa ferramentas MCP diretamente");
    expect(prompt).toContain("pediu navegador/site/login explicitamente");
    expect(prompt).toContain("sem esconder que o conector existe");
  });

  it("sem resumo: nenhuma seção de conectores inventada", () => {
    expect(buildBrowserAgentSystemPrompt()).not.toContain("CONECTORES CONECTADOS");
    expect(buildBrowserAgentSystemPrompt("ESTADO", "")).not.toContain(
      "CONECTORES CONECTADOS"
    );
  });
});

describe("shortUrlForDisplay", () => {
  it("host + caminho curto, sem query/hash/token", () => {
    const out = shortUrlForDisplay(
      "https://dashboard.kiwify.com.br/produtos/lista?token=segredo123&next=%2Fcheckout#topo"
    );
    expect(out).toBe("dashboard.kiwify.com.br/produtos/lista");
    expect(out).not.toContain("segredo");
  });

  it("caminho gigante trunca com reticências; texto encurta URLs embutidas", () => {
    expect(shortUrlForDisplay(`https://exemplo.com/${"a".repeat(200)}`).length).toBeLessThanOrEqual(56);
    expect(
      shortenUrlsInText("abriu https://kiwify.com.br/login?x=1. Depois leu a tela.")
    ).toBe("abriu kiwify.com.br/login. Depois leu a tela.");
  });
});
