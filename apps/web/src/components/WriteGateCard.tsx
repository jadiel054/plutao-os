"use client";

import { useEffect, useState } from "react";
import { dispatchAppNotification } from "@/lib/notifications/notifyService";
import type { WriteGateDetail } from "@/lib/connectors/gateDetailView";

export type WriteGateCardProps = {
  gateId: string;
  provider: string;
  capability: string;
  target: string;
  summary: string;
  contentPreview?: string | null;
  /** Prazo do gate (ISO). Com a prop, mostra contagem regressiva e
   * desabilita os botões ao expirar. Sem ela, comportamento atual. */
  expiresAt?: string | null;
  /** Detalhe rico (faz/não-faz/conta/reversível/quem pediu). Sem ele,
   * o card mostra só resumo/alvo, como antes. */
  detail?: WriteGateDetail | null;
  onResolved?: (result: { status: string; output?: string; error?: string }) => void;
};

function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function WriteGateCard({
  gateId,
  provider,
  capability,
  target,
  summary,
  contentPreview,
  expiresAt,
  detail,
  onResolved,
}: WriteGateCardProps) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const expiresMs = expiresAt ? new Date(expiresAt).getTime() : NaN;
  const hasExpiry = Number.isFinite(expiresMs);
  const remainingMs = hasExpiry ? expiresMs - now : null;
  const expired = remainingMs !== null && remainingMs <= 0 && !done;

  useEffect(() => {
    if (!hasExpiry || done || expired) return;
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [hasExpiry, done, expired]);

  const act = async (decision: "approve" | "reject") => {
    setBusy(decision);
    setError(null);
    if (decision === "approve") {
      onResolved?.({ status: "approved" });
    }
    try {
      const res = await fetch(`/api/gates/${gateId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        const msg = data.error || "Falha na decisão do gate";
        setError(msg);
        onResolved?.({ status: "failed", error: msg });
        void dispatchAppNotification({
          category: "alerts",
          title: "Falha na Ação de Escrita",
          body: msg,
          data: { gateId, status: "failed" },
        });
        return;
      }
      const status = String(data.status || decision);
      setDone(status);
      onResolved?.({ status, output: data.output });
      void dispatchAppNotification({
        category: status === "executed" ? "missions" : "alerts",
        title: status === "executed" ? "Ação Executada" : "Ação Recusada",
        body: status === "executed" ? `Escrita em ${provider} (${capability}) concluída.` : `Escrita em ${provider} foi recusada.`,
        data: { gateId, status },
      });
    } catch {
      setError("Erro de rede");
      onResolved?.({ status: "failed", error: "Erro de rede" });
      void dispatchAppNotification({
        category: "alerts",
        title: "Erro de Conexão",
        body: "Erro de rede ao processar decisão do gate.",
        data: { gateId, status: "failed" },
      });
    } finally {
      setBusy(null);
    }
  };

  if (done) {
    return (
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-sm space-y-1">
        <div className="text-xs font-mono uppercase tracking-wide text-[var(--text-muted)]">
          Gate · {provider}
        </div>
        <p className="text-[var(--text-primary)]">
          {done === "executed"
            ? "Aprovado e executado."
            : done === "rejected"
              ? "Recusado. Nenhuma alteração foi feita."
              : `Estado: ${done}`}
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-amber-500/30 bg-[var(--surface)] p-4 text-sm space-y-3">
      <div>
        <div className="text-xs font-mono uppercase tracking-wide text-amber-500/90">
          Aprovação necessária · {provider}
        </div>
        <h3 className="mt-1 font-semibold text-[var(--text-primary)]">{summary}</h3>
        <p className="mt-1 text-xs text-[var(--text-muted)] font-mono break-all">
          {capability} → {target}
        </p>
        {remainingMs !== null ? (
          <p
            className={`mt-1 text-xs font-mono ${expired ? "text-red-400" : "text-amber-300"}`}
            aria-live="off"
          >
            {expired ? "expirado" : `expira em ${formatCountdown(remainingMs)}`}
          </p>
        ) : null}
      </div>
      {detail ? (
        <div className="space-y-2 text-xs leading-relaxed">
          <div>
            <p className="font-mono font-semibold text-[var(--text-muted)]">O QUE FAZ</p>
            <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[var(--text-primary)]">
              {detail.does.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
          {detail.doesNot.length > 0 ? (
            <div>
              <p className="font-mono font-semibold text-[var(--text-muted)]">O QUE NÃO FAZ</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[var(--text-secondary)]">
                {detail.doesNot.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <dl className="space-y-0.5 text-[var(--text-secondary)]">
            {detail.account ? (
              <div>
                <dt className="inline font-mono font-semibold text-[var(--text-muted)]">Conta/recurso: </dt>
                <dd className="inline">{detail.account}</dd>
              </div>
            ) : null}
            {detail.reversible ? (
              <div>
                <dt className="inline font-mono font-semibold text-[var(--text-muted)]">Reversível? </dt>
                <dd className="inline">{detail.reversible}</dd>
              </div>
            ) : null}
            {detail.requestedBy ? (
              <div>
                <dt className="inline font-mono font-semibold text-[var(--text-muted)]">Quem pediu: </dt>
                <dd className="inline">{detail.requestedBy}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      ) : null}
      {contentPreview ? (
        <pre className="max-h-40 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--base)] p-3 text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
          {contentPreview}
        </pre>
      ) : null}
      {error ? <p className="text-xs text-red-400">{error}</p> : null}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <button
          type="button"
          disabled={busy !== null || expired}
          onClick={() => void act("approve")}
          className="plutao-press inline-flex min-h-11 items-center justify-center rounded-full bg-[linear-gradient(135deg,var(--user-gradient-start),var(--user-gradient-end))] px-5 text-[13px] font-extrabold text-[var(--base)] shadow-[0_10px_24px_color-mix(in_srgb,var(--selo)_30%,transparent)] transition md:hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
        >
          {busy === "approve" ? "Executando…" : "Aprovar"}
        </button>
        <button
          type="button"
          disabled={busy !== null || expired}
          onClick={() => void act("reject")}
          className="plutao-press inline-flex min-h-11 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[color-mix(in_srgb,var(--surface)_72%,transparent)] px-5 text-[13px] font-semibold text-[var(--text-secondary)] transition md:hover:border-[var(--selo)]/55 md:hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
        >
          {busy === "reject" ? "…" : "Recusar"}
        </button>
      </div>
    </div>
  );
}
