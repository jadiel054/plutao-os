/**
 * Trava anti-invenção (evidência antes de afirmação).
 *
 * Origem: o bot interno respondeu a um pedido de auditoria do repositório
 * com um texto genérico (Express/Supabase/Terraform/Rust) sem ter lido
 * arquivo algum. Prompt sozinho não basta: esta guarda é determinística.
 *
 * Regras:
 * - Pedido que exige evidência de código/repo (auditoria, análise do
 *   repositório, estado do código) só pode ser respondido com leitura real
 *   executada nesta conversa (tool de leitura) ou arquivo anexado.
 * - Sem leitura executada, a resposta do modelo é substituída por recusa
 *   honesta que nomeia o inventário real de ferramentas e o que falta
 *   conectar — nunca um achado inventado.
 * - O inventário (conectado / disponível / indisponível) vem do snapshot
 *   real de conectores; a resposta nunca afirma conector desconectado nem
 *   nega um conectado.
 */

export type ToolInventoryEntry = {
  provider: string;
  displayName: string;
  status: string;
};

export type EvidenceRequestKind = "code_audit" | null;

const AUDIT_PATTERNS: RegExp[] = [
  /\baudit\w*/i,
  /analis\w*\s+(o\s+|do\s+|no\s+)?(reposit[óo]rio|repo|c[óo]digo|projeto plut)/i,
  /(estado|situa[çc][ãa]o|como est[áa])\s+(do\s+|d[oa]\s+)?(reposit[óo]rio|repo|c[óo]digo)/i,
  /revis\w*\s+(o\s+|do\s+)?(reposit[óo]rio|repo|c[óo]digo)/i,
  /(estrutura|arquitetura|stack|tecnologias?)\s+(do\s+|d[oa]\s+)?(reposit[óo]rio|repo|projeto|c[óo]digo)/i,
  /quais?\s+(linguagens?|frameworks?|tecnologias?)\s+.*(projeto|reposit[óo]rio|repo|c[óo]digo)/i,
  /cobertura\s+de\s+testes/i,
];

/** O pedido exige evidência lida de código/repositório? */
export function detectEvidenceRequest(userText: string): EvidenceRequestKind {
  const text = (userText ?? "").trim();
  if (!text) return null;
  return AUDIT_PATTERNS.some((p) => p.test(text)) ? "code_audit" : null;
}

/** Capability de leitura real (não escrita, não metadado solto). */
export function isReadCapability(capability?: string | null): boolean {
  const cap = (capability ?? "").toLowerCase();
  if (!cap) return false;
  return /(read|tree|repo_get|code_search|issues_get|issues_list|pulls_list|pulls_get|files|contents|search)/.test(cap);
}

export type ExecutedTool = { provider: string; capability?: string; executed: boolean };

export function hasExecutedRead(tools: ExecutedTool[]): boolean {
  return tools.some((t) => t.executed && isReadCapability(t.capability));
}

/** Inventário real em texto curto, para atividade visível e recusa honesta. */
export function buildInventorySummary(connectors: ToolInventoryEntry[]): {
  connected: string[];
  disconnected: string[];
  line: string;
} {
  const connected = connectors.filter((c) => c.status === "connected").map((c) => c.displayName);
  const disconnected = connectors.filter((c) => c.status !== "connected").map((c) => c.displayName);
  const line =
    `Ferramentas verificadas agora — conectadas: ${connected.length ? connected.join(", ") : "nenhuma"}` +
    `; disponíveis para conectar: ${disconnected.length ? disconnected.join(", ") : "nenhuma"}.`;
  return { connected, disconnected, line };
}

/** Passo de atividade visível (estado real, não simulado). */
export function inventoryActivityStep(connectors: ToolInventoryEntry[]): string {
  const { connected, disconnected } = buildInventorySummary(connectors);
  return (
    `▸ Verificando ferramentas disponíveis: ${connected.length} conectada(s)` +
    `${connected.length ? ` (${connected.join(", ")})` : ""}` +
    `, ${disconnected.length} aguardando conexão`
  );
}

export type EvidenceDecision =
  | { allowed: true }
  | { allowed: false; refusal: string };

/**
 * Decide se a resposta pode afirmar fatos de código. Sem leitura real
 * executada e sem anexo, recusa nomeando o que falta.
 */
export function decideEvidence(opts: {
  userText: string;
  connectors: ToolInventoryEntry[];
  executedTools: ExecutedTool[];
  artifactsCount: number;
  githubConnected: boolean;
}): EvidenceDecision {
  if (detectEvidenceRequest(opts.userText) !== "code_audit") return { allowed: true };
  if (hasExecutedRead(opts.executedTools)) return { allowed: true };
  if (opts.artifactsCount > 0) return { allowed: true };

  const { line } = buildInventorySummary(opts.connectors);
  const missing = opts.githubConnected
    ? "O GitHub está conectado, mas nenhuma leitura de arquivo foi executada nesta conversa, então eu não tenho evidência para afirmar achados. Peça de novo nomeando o repositório (ex.: \"audite o repositório jadiel054/plutao-os\") para a leitura rodar de verdade."
    : "Para auditar código eu preciso ler os arquivos de verdade, e o conector GitHub não está conectado. Conecte em Configurações → Conectores e peça de novo — aí cada achado vem com arquivo:linha do que foi lido.";
  return {
    allowed: false,
    refusal:
      `Não vou inventar uma auditoria: não li o repositório nesta conversa, então qualquer achado seria chute. ${missing}\n\n${line}\n\nO que não foi lido fica como **não verificado** — prefiro dizer isso a entregar um texto genérico com cara de auditoria.`,
  };
}

/** Bloco de sistema: inventário real + regra de evidência (complementa a guarda). */
export function buildEvidenceSystemBlock(connectors: ToolInventoryEntry[]): string {
  const { line } = buildInventorySummary(connectors);
  return [
    "EVIDÊNCIA ANTES DE AFIRMAÇÃO (obrigatório):",
    `- ${line}`,
    "- Antes de responder, confira esse inventário: só use ferramenta CONECTADA; nunca afirme que um conector está conectado se ele não está, nem negue um que está.",
    "- Afirmação sobre código/repositório só com leitura real executada nesta conversa, citando arquivo:linha. O que não foi lido sai como \"não verificado\".",
    "- Sem ferramenta executada para o pedido, recuse com honestidade nomeando o que falta conectar — nunca preencha com o que uma resposta típica diria.",
    "- Mostre o que está fazendo pelos cards de atividade (pesquisando, lendo arquivo X); não narre ação que o runtime não executou.",
  ].join("\n");
}
