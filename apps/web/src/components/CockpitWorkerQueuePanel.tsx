"use client";

import { useCallback, useEffect, useState } from "react";
import {
  formatQueueProcessSummary,
  parseQueueErrorBody,
  summarizeQueueProcessResponse,
  type QueueClientError,
  type QueueProcessSummaryView,
} from "@/lib/runtime/queueClient";

type QueueCounts = {
  pending: number;
  running: number;
  waitingApproval: number;
  succeeded: number;
  failed: number;
  cancelled: number;
};

type QueueHealth = {
  checkedAt: string;
  counts: QueueCounts;
  expiredRunningLeases: number;
  stalePending?: number;
  oldestPendingAt: string | null;
  oldestWaitingApprovalAt: string | null;
};

type ProcessedEntryView = { id: string; status: string; error?: string };

type Props = {
  onNotify: (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;
};

function formatAge(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "<1 min";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function CockpitWorkerQueuePanel({ onNotify }: Props) {
  const [queue, setQueue] = useState<QueueHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [loadError, setLoadError] = useState<QueueClientError | null>(null);
  const [processError, setProcessError] = useState<QueueClientError | null>(null);
  const [lastSummary, setLastSummary] = useState<QueueProcessSummaryView | null>(null);
  const [lastEntries, setLastEntries] = useState<ProcessedEntryView[]>([]);
  const [lastRecovery, setLastRecovery] = useState<{ recovered: number; failed: number; stalePending: number } | null>(
    null
  );

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/runtime/queue", { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 401) {
          setLoadError(null);
          return;
        }
        // Erro tipado do servidor (code/message/retryable/reference). Respostas
        // não-JSON (HTML de 500 do framework) caem no fallback por status.
        setLoadError(parseQueueErrorBody(res.status, body));
        return;
      }
      setLoadError(null);
      const data = body as { queue?: QueueHealth } | null;
      if (data?.queue) setQueue(data.queue);
    } catch {
      setLoadError({
        code: "NETWORK_ERROR",
        message: "Sem resposta do servidor ao ler a fila.",
        retryable: true,
        reference: null,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  const processNow = async () => {
    setProcessing(true);
    setProcessError(null);
    try {
      const res = await fetch("/api/runtime/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxJobs: 3 }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const error = parseQueueErrorBody(res.status, data);
        setProcessError(error);
        onNotify(error.message, "error", "Worker");
        return;
      }
      const parsed = summarizeQueueProcessResponse(data);
      setLastSummary(parsed.summary);
      setLastEntries(parsed.entries);
      setLastRecovery(parsed.recovery);
      const queueData = (data as { queue?: QueueHealth } | null)?.queue;
      if (queueData) setQueue(queueData);
      const line = formatQueueProcessSummary(parsed.summary);
      onNotify(line, parsed.summary.failed > 0 ? "warning" : "success", "Worker");
      await refresh();
    } catch {
      const error: QueueClientError = {
        code: "NETWORK_ERROR",
        message: "Sem resposta do servidor ao processar a fila.",
        retryable: true,
        reference: null,
      };
      setProcessError(error);
      onNotify(error.message, "error", "Worker");
    } finally {
      setProcessing(false);
    }
  };

  const c = queue?.counts;
  const failedEntries = lastEntries.filter((entry) => entry.status === "FAILED" || entry.status === "ERROR");

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4 shadow-xs">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-mono font-semibold text-[var(--text-muted)] flex items-center gap-1.5">
            <span>⚙️</span> FILA DO WORKER (suas missões)
          </div>
          <p className="text-[11px] text-[var(--text-muted)] mt-1">
            Jobs duráveis desta conta. Atualiza a cada 30s · cron global a cada ~2 min.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 self-start">
          <button
            type="button"
            disabled={loading || processing}
            onClick={() => void refresh()}
            className="px-3 py-1.5 rounded-xl border border-[var(--border)] text-xs font-medium cursor-pointer disabled:opacity-50 hover:border-[var(--selo)]/50"
          >
            Atualizar
          </button>
          <button
            type="button"
            disabled={loading || processing}
            onClick={() => void processNow()}
            className="px-3 py-1.5 rounded-xl bg-[var(--selo)] text-[var(--base)] text-xs font-semibold cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
          >
            {processing ? (
              <>
                <span className="w-3 h-3 rounded-full border-2 border-[var(--base)]/30 border-t-[var(--base)] animate-spin" />
                Processando…
              </>
            ) : (
              "Processar fila agora"
            )}
          </button>
        </div>
      </div>

      {loadError && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/5 p-3 space-y-2">
          <p className="text-xs font-semibold text-red-200">{loadError.message}</p>
          <p className="text-[10px] font-mono text-[var(--text-muted)]">
            código: {loadError.code}
            {loadError.reference ? ` · ref: ${loadError.reference}` : ""} ·{" "}
            {loadError.retryable ? "pode tentar de novo" : "requer ação (não é transitório)"}
          </p>
          <button
            type="button"
            disabled={loading || processing}
            onClick={() => void refresh()}
            className="rounded-lg border border-red-500/40 px-3 py-1 text-[11px] text-red-200 cursor-pointer disabled:opacity-50"
          >
            Nova tentativa
          </button>
        </div>
      )}

      {processError && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/5 p-3 space-y-2">
          <p className="text-xs font-semibold text-red-200">Processamento não concluído: {processError.message}</p>
          <p className="text-[10px] font-mono text-[var(--text-muted)]">
            código: {processError.code}
            {processError.reference ? ` · ref: ${processError.reference}` : ""}
          </p>
          <button
            type="button"
            disabled={processing}
            onClick={() => void processNow()}
            className="rounded-lg border border-red-500/40 px-3 py-1 text-[11px] text-red-200 cursor-pointer disabled:opacity-50"
          >
            Tentar processar de novo
          </button>
        </div>
      )}

      {loading && !queue && !loadError ? (
        <p className="text-xs font-mono text-[var(--text-muted)]">Carregando contagens…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {(
              [
                { key: "pending", label: "PENDING", color: "text-amber-400" },
                { key: "running", label: "RUNNING", color: "text-sky-400" },
                { key: "waitingApproval", label: "WAITING", color: "text-violet-400" },
                { key: "succeeded", label: "OK", color: "text-emerald-400" },
                { key: "failed", label: "FAILED", color: "text-red-400" },
                { key: "cancelled", label: "CANCEL", color: "text-[var(--text-muted)]" },
              ] as const
            ).map((item) => (
              <div
                key={item.key}
                className="rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2.5"
              >
                <span className="block text-[10px] font-mono text-[var(--text-muted)]">{item.label}</span>
                <span className={`text-lg font-bold tabular-nums ${item.color}`}>
                  {c ? c[item.key] : "—"}
                </span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] font-mono text-[var(--text-muted)]">
            <span>
              Leases expirados:{" "}
              <strong className="text-[var(--text-primary)]">{queue?.expiredRunningLeases ?? 0}</strong>
            </span>
            <span>
              PENDING antigos:{" "}
              <strong className={queue?.stalePending ? "text-amber-400" : "text-[var(--text-primary)]"}>
                {queue?.stalePending ?? 0}
              </strong>
            </span>
            <span>PENDING mais antigo: {formatAge(queue?.oldestPendingAt ?? null)}</span>
            <span>WAITING mais antigo: {formatAge(queue?.oldestWaitingApprovalAt ?? null)}</span>
            {queue?.checkedAt && (
              <span>check: {new Date(queue.checkedAt).toLocaleTimeString("pt-BR")}</span>
            )}
          </div>

          {lastSummary && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--base)] p-3 space-y-1">
              <p className="text-[11px] font-mono text-[var(--selo)]">
                {formatQueueProcessSummary(lastSummary)}
              </p>
              {lastRecovery && (lastRecovery.recovered > 0 || lastRecovery.failed > 0) && (
                <p className="text-[10px] font-mono text-[var(--text-muted)]">
                  recuperação: {lastRecovery.recovered} devolvido(s) à fila
                  {lastRecovery.failed > 0 ? ` · ${lastRecovery.failed} esgotado(s)` : ""}
                </p>
              )}
              {failedEntries.length > 0 && (
                <ul className="space-y-0.5">
                  {failedEntries.slice(0, 5).map((entry) => (
                    <li key={entry.id} className="text-[10px] font-mono text-red-300/90 truncate">
                      {entry.id.slice(0, 8)}… · {entry.status}
                      {entry.error ? ` · ${entry.error.slice(0, 80)}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {(c?.pending ?? 0) > 0 && (
            <p className="text-[11px] text-amber-400/90">
              Há {c!.pending} job(s) pendente(s). Use &quot;Processar fila agora&quot; ou aguarde o cron (~2 min).
            </p>
          )}
          {(c?.waitingApproval ?? 0) > 0 && (
            <p className="text-[11px] text-violet-400/90">
              {c!.waitingApproval} job(s) aguardando Write Gate — aprove o card no chat ou ative autonomia
              elevada/total em Configurações → Conta.
            </p>
          )}
        </>
      )}
    </section>
  );
}
