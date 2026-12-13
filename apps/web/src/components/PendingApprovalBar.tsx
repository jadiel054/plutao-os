"use client";

/**
 * Barra de pendência acima do campo de mensagem (requisito do Jadiel,
 * 2026-12-13, padrão dos cards do Muse): havendo aprovação pendente,
 * mostra "Uma tarefa precisa de análise" + botão Analisar, que leva
 * ao card detalhado. Sem pendência, não renderiza nada.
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
      className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2"
    >
      <p className="text-xs font-semibold text-amber-200">
        <span aria-hidden="true">● </span>
        {label}
      </p>
      <button
        type="button"
        onClick={onAnalyze}
        className="min-h-9 shrink-0 rounded-lg border border-amber-500/60 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-100 cursor-pointer"
      >
        Analisar
      </button>
    </div>
  );
}
