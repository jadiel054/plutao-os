/**
 * Helpers de leitura das respostas de `/api/runtime/queue` no cliente.
 *
 * O painel do Cockpit nunca deve mostrar só "Falha ao ler fila do worker":
 * toda falha tem código, mensagem sanitizada, indicação de nova tentativa e
 * uma referência curta para correlação com o log do servidor.
 */

export type QueueClientError = {
  code: string;
  message: string;
  retryable: boolean;
  reference: string | null;
};

export type QueueProcessSummaryView = {
  processed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  requeued: number;
  remaining: number | null;
};

export type QueueProcessedEntry = {
  id: string;
  status: string;
  error?: string;
};

const DEFAULT_BY_STATUS: Record<number, { code: string; message: string; retryable: boolean }> = {
  401: { code: "UNAUTHORIZED", message: "Sessão expirada. Entre novamente.", retryable: false },
  403: { code: "FORBIDDEN", message: "Sem permissão para operar esta fila.", retryable: false },
  404: { code: "NOT_FOUND", message: "Recurso da fila não encontrado.", retryable: false },
  409: { code: "CONFLICT", message: "O estado da fila mudou durante a operação.", retryable: true },
  429: { code: "RATE_LIMITED", message: "Muitas tentativas em pouco tempo. Aguarde.", retryable: true },
  503: { code: "QUEUE_UNAVAILABLE", message: "Fila do worker indisponível no momento.", retryable: true },
};

function cleanText(value: unknown, max = 240): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > 0 ? clean.slice(0, max) : null;
}

/**
 * Converte a resposta (JSON tipado OU HTML/texto de erro do framework) em um
 * erro exibível. Nunca lança.
 */
export function parseQueueErrorBody(status: number, body: unknown): QueueClientError {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const fallback = DEFAULT_BY_STATUS[status] ?? {
    code: status >= 500 ? "QUEUE_UNAVAILABLE" : "UNEXPECTED",
    message: `Falha inesperada na fila (HTTP ${status}).`,
    retryable: status >= 500,
  };
  const code = cleanText(record?.code, 60) ?? fallback.code;
  const message =
    cleanText(record?.message) ??
    cleanText(record?.error) ??
    fallback.message;
  const retryable = typeof record?.retryable === "boolean" ? record.retryable : fallback.retryable;
  const reference = cleanText(record?.reference, 40);
  return { code, message, retryable, reference };
}

/** Resumo real do POST "Processar fila agora" (processados, falhas, restantes). */
export function summarizeQueueProcessResponse(data: unknown): {
  summary: QueueProcessSummaryView;
  entries: QueueProcessedEntry[];
  recovery: { recovered: number; failed: number; stalePending: number } | null;
} {
  const record = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const rawSummary =
    record.summary && typeof record.summary === "object"
      ? (record.summary as Record<string, unknown>)
      : {};
  const entries = Array.isArray(record.processed)
    ? (record.processed as Array<Record<string, unknown>>).map((entry) => ({
        id: String(entry?.id ?? ""),
        status: String(entry?.status ?? "UNKNOWN").toUpperCase(),
        error: typeof entry?.error === "string" ? entry.error : undefined,
      }))
    : [];
  const num = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;

  const summary: QueueProcessSummaryView = {
    processed: num(rawSummary.processed, entries.length),
    succeeded: num(rawSummary.succeeded, entries.filter((e) => e.status === "SUCCEEDED").length),
    failed: num(
      rawSummary.failed,
      entries.filter((e) => e.status === "FAILED" || e.status === "ERROR").length
    ),
    cancelled: num(rawSummary.cancelled, entries.filter((e) => e.status === "CANCELLED").length),
    requeued: num(
      rawSummary.requeued,
      entries.filter((e) => ["PENDING", "REQUEUED", "CONTINUED", "WAITING_APPROVAL"].includes(e.status))
        .length
    ),
    remaining: typeof rawSummary.remaining === "number" ? rawSummary.remaining : null,
  };

  const rawRecovery =
    record.recovery && typeof record.recovery === "object"
      ? (record.recovery as Record<string, unknown>)
      : null;
  const recovery =
    rawRecovery &&
    (Array.isArray(rawRecovery.items) ||
      Array.isArray(rawRecovery.recovered) ||
      Array.isArray(rawRecovery.failed))
      ? {
          recovered: Array.isArray(rawRecovery.recovered) ? rawRecovery.recovered.length : 0,
          failed: Array.isArray(rawRecovery.failed) ? rawRecovery.failed.length : 0,
          stalePending:
            rawRecovery.stalePending && typeof rawRecovery.stalePending === "object"
              ? num((rawRecovery.stalePending as Record<string, unknown>).count, 0)
              : 0,
        }
      : null;

  return { summary, entries, recovery };
}

/** Linha única com o resultado real do lote. */
export function formatQueueProcessSummary(summary: QueueProcessSummaryView): string {
  const parts = [`Processados ${summary.processed}`, `falhas ${summary.failed}`];
  if (summary.succeeded > 0) parts.push(`ok ${summary.succeeded}`);
  if (summary.requeued > 0) parts.push(`re-enfileirados ${summary.requeued}`);
  if (summary.cancelled > 0) parts.push(`cancelados ${summary.cancelled}`);
  parts.push(summary.remaining === null ? "restantes ?" : `restantes ${summary.remaining}`);
  return parts.join(" · ");
}

export function formatQueueError(error: QueueClientError): string {
  return error.reference ? `${error.code} · ${error.message} (ref ${error.reference})` : `${error.code} · ${error.message}`;
}
