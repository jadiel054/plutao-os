"use client";

/**
 * Barra de pendência acima do campo de mensagem (requisito do Jadiel,
 * 2026-12-13; reforçado em 2026-12-14, padrão dos cards do Muse):
 * havendo aprovação pendente, mostra "Uma tarefa precisa de análise"
 * (com contagem quando são várias) + botão Analisar. A barra é a
 * ÚNICA entrada: o card detalhado só aparece depois do Analisar, na
 * folha de revisão (ApprovalReview). Sem pendência, não renderiza nada.
 */
import { pendingApprovalBarLabel } from "@/lib/connectors/gateDetailView";

export function PendingApprovalBar({
  count,
  onAnalyze,
}: {
  count: number;
  onAnalyze: () => void;
}) {
  const label = pendingApprovalBarLabel(count);
  if (!label) return null;
  return (
    <div
      role="status"
      className="plutao-stagger-in flex min-w-0 items-center justify-between gap-3 rounded-2xl border border-[var(--selo)]/45 bg-[var(--selo)]/10 px-3 py-2"
    >
      <p className="min-w-0 text-xs font-semibold text-[var(--text-primary)]">
        <span aria-hidden="true">● </span>
        {label}
      </p>
      <button
        type="button"
        onClick={onAnalyze}
        aria-haspopup="dialog"
        className="plutao-press min-h-11 shrink-0 rounded-xl border border-[var(--selo)]/60 bg-[var(--selo)]/15 px-4 text-xs font-semibold text-[var(--selo)] cursor-pointer"
      >
        Analisar
      </button>
    </div>
  );
}
