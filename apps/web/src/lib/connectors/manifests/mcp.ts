import type { ConnectorManifest } from "./types";

/**
 * MCP PERSONALIZADO (fatia 6 da frente de UX/F7) — runtime cliente MCP.
 *
 * Servidor MCP é código de terceiro registrado pelo Jadiel (nome + URL
 * https, credencial opcional cifrada). Este manifesto é `runtimeOnly`:
 * não vira card do catálogo de conectores — cada servidor registrado
 * aparece na seção própria "Servidores MCP personalizados", com estado
 * real e ferramentas listadas pelo botão Testar.
 *
 * Capabilities genéricas (as ferramentas reais são dinâmicas, vêm do
 * servidor):
 *  - `tools_list` / `tool_call_read`: leitura. Só executa ferramenta que
 *    o servidor anota como `readOnlyHint: true`; sem anotação, a
 *    chamada cai no caminho de escrita (fail-closed).
 *  - `tool_call_write`: escrita, sempre com Write Gate humano — está na
 *    denylist de auto-aprovação (`lib/agente/autonomy.ts`), então nem o
 *    modo Total executa ferramenta de terceiro sem card.
 *
 * Quem executa é o serviço dedicado (`lib/mcp/customServers.ts` +
 * `lib/mcp/customClient.ts`); o runner REST genérico não fala MCP.
 * Descrição de ferramenta é conteúdo não confiável: é exibida como
 * dado, nunca vira instrução do sistema.
 */
export const mcpManifest: ConnectorManifest = {
  provider: "mcp",
  displayName: "MCP personalizado",
  description:
    "Servidores MCP registrados por você (Streamable HTTP/SSE). Leitura liberada só para ferramenta anotada como somente-leitura; escrita sempre com aprovação.",
  category: "desenvolvedores",
  featured: false,
  authMode: "internal",
  baseUrl: "",
  runtimeOnly: true,
  capabilities: [
    {
      name: "tools_list",
      description: "Listar as ferramentas reais de um servidor MCP registrado",
      mode: "read",
      request: { method: "POST", path: "/mcp", body: { method: "tools/list" } },
    },
    {
      name: "tool_call_read",
      description:
        "Chamar ferramenta MCP anotada pelo servidor como somente-leitura (readOnlyHint)",
      mode: "read",
      request: { method: "POST", path: "/mcp", body: { method: "tools/call" } },
      requiredArgs: ["server_id", "tool_name"],
    },
    {
      name: "tool_call_write",
      description:
        "Chamar ferramenta MCP de escrita (ou sem anotação de leitura) — exige aprovação humana no card",
      mode: "write",
      request: { method: "POST", path: "/mcp", body: { method: "tools/call" } },
      requiredArgs: ["server_id", "tool_name"],
    },
  ],
};
