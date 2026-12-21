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
      className="plutao-stagger-in flex min-w-0 items-center justify-between gap-3 rounded-[1.35rem] border border-[var(--selo)]/45 bg-[linear-gradient(145deg,color-mix(in_srgb,var(--surface-elevated)_92%,var(--selo)_8%),var(--surface-elevated))] px-4 py-3 shadow-[0_16px_38px_color-mix(in_srgb,var(--base)_55%,transparent)]"
    >
      <p className="min-w-0 text-xs font-semibold text-[var(--text-primary)]">
        <span aria-hidden="true">● </span>
        {label}
      </p>
      <button
        type="button"
        onClick={onAnalyze}
        aria-haspopup="dialog"
        className="plutao-press inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-[linear-gradient(135deg,var(--user-gradient-start),var(--user-gradient-end))] px-5 text-[13px] font-extrabold text-[var(--base)] shadow-[0_10px_24px_color-mix(in_srgb,var(--selo)_30%,transparent)] transition md:hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] cursor-pointer"
      >
        Analisar <span aria-hidden className="text-base leading-none">→</span>
      </button>
    </div>
  );
}
