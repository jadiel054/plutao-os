const SUCCEEDED_STATUSES = new Set(["SUCCEEDED"]);
const FAILED_STATUSES = new Set(["FAILED", "ERROR"]);
const REQUEUED_STATUSES = new Set(["PENDING", "REQUEUED", "CONTINUED", "WAITING_APPROVAL"]);

export type QueueProcessSummary = {
  processed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  requeued: number;
  remaining: number | null;
};

/**
 * Resumo do lote a partir do que o executor realmente retornou. `remaining`
 * vem da leitura da fila após o processamento (PENDING + RUNNING + WAITING);
 * sem leitura confiável fica `null` em vez de um número inventado.
 */
export function summarizeProcessed(
  processed: Array<Record<string, unknown>>,
  queue: { counts: { pending: number; running: number; waitingApproval: number } } | null
): QueueProcessSummary {
  const entries = Array.isArray(processed) ? processed : [];
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  let requeued = 0;
  for (const entry of entries) {
    const status = String(entry?.status ?? "").toUpperCase();
    if (SUCCEEDED_STATUSES.has(status)) succeeded += 1;
    else if (FAILED_STATUSES.has(status)) failed += 1;
    else if (status === "CANCELLED") cancelled += 1;
    else if (REQUEUED_STATUSES.has(status)) requeued += 1;
  }
  return {
    processed: entries.length,
    succeeded,
    failed,
    cancelled,
    requeued,
    remaining: queue
      ? queue.counts.pending + queue.counts.running + queue.counts.waitingApproval
      : null,
  };
}
