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

/**
 * Silêncio máximo tolerado do worker antes de declarar indisponibilidade:
 * 5 min = 2+ ciclos perdidos do cron de ~2 min, abaixo do limiar de 15 min
 * de PENDING antigo. Um job em execução pode levar minutos, mas o lease é
 * renovado por heartbeat — silêncio aqui significa que nada foi tocado.
 */
export const WORKER_SILENCE_MS = 5 * 60 * 1000;

export type QueueHealthInput = {
  counts: {
    pending: number;
    running: number;
    waitingApproval: number;
    succeeded: number;
    failed: number;
    cancelled: number;
  };
  expiredRunningLeases?: number;
  stalePending?: number;
  oldestPendingAt?: string | null;
  lastActivityAt?: string | null;
  trigger?: {
    wakeEnabled: boolean;
    queueEnabled: boolean;
    vercelEnv: string | null;
  } | null;
};

export type WorkerStatus = "empty" | "healthy" | "unavailable";

function ageMs(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const ms = nowMs - new Date(iso).getTime();
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/**
 * Estado operacional do worker a partir do health da fila (função pura).
 *
 * - "empty": nenhum job neste escopo — nada a drenar, não é alarme.
 * - "unavailable": há trabalho pendente/travado E nenhuma atividade do
 *   worker há mais que WORKER_SILENCE_MS (ou nunca houve atividade). É o
 *   caso do incidente de 08/12: missão PENDING por 8 min sem nenhuma
 *   execução do workflow, enquanto a UI dizia "aguarde o cron (~2 min)".
 * - "healthy": todo o resto — inclusive PENDING recente (ainda dentro da
 *   cadência) e PENDING antigo com o worker ativo (ele está ocupado com
 *   outro job; um job pode levar minutos).
 */
export function deriveWorkerStatus(
  health: QueueHealthInput,
  nowMs: number = Date.now()
): { status: WorkerStatus; silenceMs: number | null } {
  const c = health.counts;
  const total =
    c.pending + c.running + c.waitingApproval + c.succeeded + c.failed + c.cancelled;
  if (total === 0) return { status: "empty", silenceMs: null };

  const silenceMs = ageMs(health.lastActivityAt, nowMs);
  const silent = silenceMs === null || silenceMs > WORKER_SILENCE_MS;
  const oldestPendingMs = ageMs(health.oldestPendingAt, nowMs);
  const stuckWork =
    (c.pending > 0 && oldestPendingMs !== null && oldestPendingMs > WORKER_SILENCE_MS) ||
    (health.stalePending ?? 0) > 0 ||
    (health.expiredRunningLeases ?? 0) > 0;

  return { status: stuckWork && silent ? "unavailable" : "healthy", silenceMs };
}

export type QueueProcessOutcomeKind = "processed" | "empty" | "nothing_claimable";

/**
 * Aviso do acionador por wake (null quando não há nada a avisar).
 *
 * Quando o wake está desligado, missões criadas no chat não acordam o
 * worker — o dreno depende só do cron do GitHub, que já ficou 2h sem
 * disparar (08/12) e já deixou uma missão PENDING 14 min sem claim
 * (reteste pós-#234). O Cockpit mostra o motivo exato em vez de deixar
 * o usuário descobrir no reteste manual.
 */
export function describeTriggerState(
  trigger: QueueHealthInput["trigger"]
): string | null {
  if (!trigger || trigger.wakeEnabled) return null;
  if (!trigger.queueEnabled) {
    return "Acionador por wake desligado: RUNTIME_WORKER_QUEUE_ENABLED não está ligado neste servidor — missões do chat não acordam o worker; o dreno depende só do cron do GitHub.";
  }
  return `Acionador por wake desligado: ambiente ${trigger.vercelEnv ?? "desconhecido"} (o wake só dispara em production).`;
}

export type QueueProcessOutcome = {
  kind: QueueProcessOutcomeKind;
  message: string;
  detail: string | null;
};

/**
 * Resultado do "Processar fila agora" em linguagem de aceito/ignorado/falhou
 * (falha HTTP continua no caminho de erro do painel, não aqui).
 *
 * - processed: o pedido foi aceito e processou jobs — linha do resumo real.
 * - empty: aceito, fila vazia — nada a processar.
 * - nothing_claimable: aceito, mas nenhum job foi processado agora — os
 *   restantes não estavam elegíveis (Write Gate, em execução em outra
 *   invocação, ou fora da janela). Não é falha: o pedido chegou ao servidor.
 */
export function describeProcessOutcome(
  summary: QueueProcessSummaryView,
  counts: QueueHealthInput["counts"] | null
): QueueProcessOutcome {
  if (summary.processed > 0) {
    return { kind: "processed", message: formatQueueProcessSummary(summary), detail: null };
  }
  const remaining =
    summary.remaining ??
    (counts ? counts.pending + counts.running + counts.waitingApproval : null);
  if (remaining === 0) {
    return {
      kind: "empty",
      message: "Solicitação aceita — fila vazia, nada a processar.",
      detail: null,
    };
  }
  if (remaining === null) {
    return {
      kind: "nothing_claimable",
      message: "Solicitação aceita — nenhum job processado agora.",
      detail: "Não foi possível confirmar os restantes (a leitura da fila falhou).",
    };
  }
  const waiting = counts?.waitingApproval ?? 0;
  const pending = counts?.pending ?? 0;
  return {
    kind: "nothing_claimable",
    message: `Solicitação aceita — nenhum job processado agora (restantes ${remaining}).`,
    detail:
      waiting > 0
        ? `${waiting} job(s) aguardando Write Gate — aprove o card no chat.`
        : pending > 0
          ? "Nenhum job pendente estava elegível para reivindicação agora."
          : "Jobs restantes em execução em outra invocação.",
  };
}

export function formatQueueError(error: QueueClientError): string {
  return error.reference ? `${error.code} · ${error.message} (ref ${error.reference})` : `${error.code} · ${error.message}`;
}
