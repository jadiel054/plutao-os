/**
 * M2 — visão das sessões do computador no Cockpit (módulo seguro para o
 * cliente: só tipos, derivação pura e parse de resposta — nenhuma importação
 * de banco ou segredo). É o mesmo split de `lib/runtime/queueClient.ts`
 * (visão) e `lib/runtime/runtimeJobHealth.ts` (leitura no servidor).
 *
 * O que o painel mostra, por escopo: último save e tamanho do estado cifrado.
 * NUNCA: cookies, valores de localStorage, variáveis de env, comandos ou
 * saídas de comando — o servidor nem sequer decifra o estado para esta
 * leitura (só `octet_length` do blob cifrado). O painel responde "o bot
 * continua logado?" e "a persistência está ativa?" sem expor segredo algum.
 * O detalhe restored/persisted de cada rodada continua no `store-run.json`
 * (aqui só existe o último save por escopo).
 */

/** Uma sessão durável salva no Neon (só metadados — nunca o conteúdo). */
export type ComputerSessionRowSummary = {
  scope: string;
  /** Último save (ISO) ou null quando a linha não tem timestamp válido. */
  updatedAt: string | null;
  /** Tamanho do blob cifrado, em bytes. */
  sizeBytes: number;
};

export type ComputerSessionKind = "browser" | "terminal";

export type ComputerSessionKindHealth = {
  kind: ComputerSessionKind;
  /** false quando a tabela não existe (migration ainda não aplicada). */
  tableExists: boolean;
  /** true quando a leitura falhou por outro motivo (não se sabe se a tabela existe). */
  readError: boolean;
  sessions: ComputerSessionRowSummary[];
};

export type ComputerSessionHealth = {
  checkedAt: string;
  browser: ComputerSessionKindHealth;
  terminal: ComputerSessionKindHealth;
};

export type ComputerSessionKindStatus = "active" | "empty" | "inactive" | "error";

/**
 * Estado de um tipo de sessão a partir da leitura (função pura).
 *
 * - "error": a leitura falhou — não se sabe o estado real, não é "inativo".
 * - "inactive": a tabela não existe (migration ainda não aplicada).
 * - "empty": tabela pronta, nenhuma sessão salva ainda.
 * - "active": ao menos uma sessão salva.
 */
export function deriveComputerSessionKindStatus(
  health: ComputerSessionKindHealth
): ComputerSessionKindStatus {
  if (health.readError) return "error";
  if (!health.tableExists) return "inactive";
  if (health.sessions.length === 0) return "empty";
  return "active";
}

/** Linha de status em pt-BR para o painel (função pura). */
export function describeComputerSessionKind(
  kind: ComputerSessionKind,
  status: ComputerSessionKindStatus
): string {
  const migration = kind === "browser" ? "0046" : "0047";
  switch (status) {
    case "active":
      return kind === "browser"
        ? "Sessão do navegador salva — o bot continua logado entre as rodadas."
        : "Contexto do terminal salvo — pasta, variáveis e histórico sobrevivem entre execuções.";
    case "empty":
      return kind === "browser"
        ? "Tabela pronta, nenhuma sessão de navegador salva ainda — a próxima coleta do Bot Loja salva a primeira."
        : "Tabela pronta, nenhuma sessão de terminal salva ainda — o próximo comando com session salva a primeira.";
    case "inactive":
      return `Persistência inativa — migration ${migration} não aplicada no Neon.`;
    case "error":
      return kind === "browser"
        ? "Não foi possível ler as sessões do navegador — tente atualizar."
        : "Não foi possível ler as sessões do terminal — tente atualizar.";
  }
}

export type ComputerSessionsClientError = {
  code: string;
  message: string;
  retryable: boolean;
  reference: string | null;
};

function cleanText(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}

/** Erro tipado da rota (mesmo formato de `parseQueueErrorBody`). */
export function parseComputerSessionsErrorBody(
  status: number,
  body: unknown
): ComputerSessionsClientError {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const fallback = {
    code: status >= 500 ? "COMPUTER_SESSIONS_UNAVAILABLE" : "UNEXPECTED",
    message: `Falha inesperada ao ler as sessões (HTTP ${status}).`,
    retryable: status >= 500,
  };
  return {
    code: cleanText(record?.code, 60) ?? fallback.code,
    message: cleanText(record?.message) ?? cleanText(record?.error) ?? fallback.message,
    retryable: typeof record?.retryable === "boolean" ? record.retryable : fallback.retryable,
    reference: cleanText(record?.reference, 40),
  };
}

/** Valida a forma do payload `sessions` da rota (nunca confia no JSON cru). */
export function parseComputerSessionsBody(body: unknown): ComputerSessionHealth | null {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const sessions = record?.sessions as Record<string, unknown> | null;
  if (!sessions || typeof sessions !== "object") return null;
  const browser = parseKindHealth(sessions.browser);
  const terminal = parseKindHealth(sessions.terminal);
  if (!browser || !terminal) return null;
  const checkedAt =
    typeof sessions.checkedAt === "string" ? sessions.checkedAt : new Date().toISOString();
  return { checkedAt, browser, terminal };
}

function parseKindHealth(value: unknown): ComputerSessionKindHealth | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.kind !== "browser" && record.kind !== "terminal") return null;
  if (typeof record.tableExists !== "boolean" || typeof record.readError !== "boolean") return null;
  if (!Array.isArray(record.sessions)) return null;
  const sessions: ComputerSessionRowSummary[] = [];
  for (const entry of record.sessions as unknown[]) {
    if (!entry || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    if (typeof e.scope !== "string" || e.scope.length === 0) return null;
    if (typeof e.sizeBytes !== "number" || !Number.isFinite(e.sizeBytes) || e.sizeBytes < 0)
      return null;
    if (e.updatedAt !== null && typeof e.updatedAt !== "string") return null;
    sessions.push({
      scope: e.scope,
      updatedAt: e.updatedAt as string | null,
      sizeBytes: e.sizeBytes,
    });
  }
  return {
    kind: record.kind,
    tableExists: record.tableExists,
    readError: record.readError,
    sessions,
  };
}
