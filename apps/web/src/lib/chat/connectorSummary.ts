/**
 * Resumo COMPACTO dos conectores conectados para a narrativa do fluxo
 * navegador (bateria 2026-12-20): a Kiwify conectada (135 ferramentas
 * MCP) era invisível no prompt do navegador e o agente agia como se
 * ela não existisse. Só conectados, nome + nº de ferramentas + poucos
 * nomes de capacidade — nunca a lista inteira (135 nomes estouram o
 * prompt) e nunca promessa de execução MCP (não há runner MCP no
 * chat: mencionar/oferecer a rota, não executar por ela).
 */
export type ConnectorSummaryInput = {
  displayName: string;
  provider: string;
  status: string;
  capabilities?: ReadonlyArray<{ name: string }> | null;
};

const MAX_CAPABILITY_NAMES = 6;

export function buildConnectedConnectorSummary(
  connectors: readonly ConnectorSummaryInput[] | null | undefined
): string {
  const connected = (connectors ?? []).filter((c) => c.status === "connected");
  if (connected.length === 0) return "";
  const lines = connected.map((c) => {
    const caps = c.capabilities ?? [];
    const isMcp = c.provider.startsWith("mcp:");
    const kind = isMcp ? "MCP" : "conector";
    const count =
      caps.length > 0
        ? `${caps.length} ferramenta${caps.length === 1 ? "" : "s"}`
        : "sem ferramentas listadas";
    const names = caps.slice(0, MAX_CAPABILITY_NAMES).map((cap) => cap.name);
    const more = caps.length > names.length ? `, +${caps.length - names.length} outras` : "";
    const examples = names.length > 0 ? ` (ex.: ${names.join(", ")}${more})` : "";
    return `- ${c.displayName} (${kind}, ${count})${examples}: conectado.`;
  });
  return lines.join("\n");
}
