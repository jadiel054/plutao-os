"use client";

/**
 * Revisão de aprovação (requisito do Jadiel, 2026-12-14, padrão Muse):
 * a barra "Uma tarefa precisa de análise" é a ÚNICA entrada — o card
 * detalhado não fica solto no chat; ele só aparece depois de clicar em
 * Analisar, numa folha/modal, um gate por vez. Aprovar/recusar avança
 * para o próximo pendente e fecha quando não sobra nenhum; fechar sem
 * decidir mantém a barra.
 *
 * Três superfícies: app/APK e navegador mobile abrem folha inferior
 * (safe-area, sobe de baixo); navegador desktop abre modal centrado.
 * Toque ≥44px, nada corta a 320px, reduced-motion desliga a animação
 * (plutao-sheet-up já respeita), cores só por tokens da paleta.
 */
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { WriteGateCard } from "@/components/WriteGateCard";
import type { WriteGateDetail } from "@/lib/connectors/gateDetailView";

export type ApprovalReviewGate = {
  id: string;
  provider: string;
  capability: string;
  target: string;
  summary: string;
  contentPreview?: string | null;
  expiresAt?: string | null;
  detail?: WriteGateDetail | null;
};

export type GateResolution = {
  status: string;
  output?: string;
  error?: string;
};

/** Evento para abrir a revisão de outro ponto da tela (ex.: barra do
 * chat do bot abre a folha da caixa de aprovações do espaço). */
export const OPEN_APPROVAL_REVIEW_EVENT = "plutao:open-approval-review";

/**
 * Estado da revisão sobre a lista de gates pendentes do pai.
 * `advanceAfter` é chamado na decisão terminal (executado/recusado):
 * abre o próximo pendente ou fecha se não sobrar nenhum. Se o gate
 * aberto sair da lista por fora (expirou, resolvido em outra tela), a
 * folha fecha sozinha — nunca mostra card de gate que não existe mais.
 */
export function useApprovalReview<T extends { id: string }>(gates: T[]) {
  const [reviewId, setReviewId] = useState<string | null>(null);
  const reviewGate = gates.find((gate) => gate.id === reviewId) ?? null;
  const position = reviewGate ? gates.indexOf(reviewGate) + 1 : 0;

  const open = useCallback(
    (gateId?: string) => {
      setReviewId((current) => {
        if (gateId) return gateId;
        return current && gates.some((gate) => gate.id === current)
          ? current
          : (gates[0]?.id ?? null);
      });
    },
    [gates]
  );

  const close = useCallback(() => setReviewId(null), []);

  const advanceAfter = useCallback(
    (resolvedId: string) => {
      const rest = gates.filter((gate) => gate.id !== resolvedId);
      setReviewId(rest[0]?.id ?? null);
    },
    [gates]
  );

  return { reviewGate, position, total: gates.length, open, close, advanceAfter };
}

export function ApprovalReviewSheet({
  gate,
  position,
  total,
  onClose,
  onResolved,
}: {
  gate: ApprovalReviewGate | null;
  position: number;
  total: number;
  onClose: () => void;
  onResolved: (gate: ApprovalReviewGate, result: GateResolution) => void;
}) {
  useEffect(() => {
    if (!gate) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [gate, onClose]);

  if (!gate) return null;
  // Portal: ancestral com transform (transição de página) viraria bloco
  // contentor do fixed e a folha grudaria no documento, não na tela.
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Analisar aprovação"
      className="fixed inset-0 z-[100] flex items-end justify-center p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:items-center sm:p-4"
    >
      <button
        type="button"
        aria-label="Fechar análise"
        onClick={onClose}
        className="absolute inset-0 bg-black/60 backdrop-blur-sm cursor-pointer"
      />
      <div className="plutao-sheet-up relative max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-[1.75rem] border border-[var(--selo)]/30 bg-[linear-gradient(160deg,color-mix(in_srgb,var(--surface-elevated)_93%,var(--selo)_7%),var(--surface-elevated)_42%)] p-4 shadow-[0_28px_70px_color-mix(in_srgb,var(--base)_78%,transparent)] sm:p-5">
        <div className="mb-3 flex min-w-0 items-center justify-between gap-3 px-1">
          <div className="min-w-0">
            <p className="text-[11px] font-extrabold tracking-[0.14em] text-[var(--selo)] uppercase">
              Confirmação pendente
            </p>
            <h2 className="mt-1 min-w-0 text-base font-bold tracking-[-0.01em] text-[var(--text-primary)]">
            Analisar aprovação
            {total > 1 ? (
              <span className="ml-2 text-xs font-medium text-[var(--text-muted)]">
                {position} de {total}
              </span>
            ) : null}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="plutao-press flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[color-mix(in_srgb,var(--surface)_72%,transparent)] text-sm text-[var(--text-secondary)] transition md:hover:border-[var(--selo)]/55 md:hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] cursor-pointer"
          >
            ✕
          </button>
        </div>
        <WriteGateCard
          key={gate.id}
          gateId={gate.id}
          provider={gate.provider}
          capability={gate.capability}
          target={gate.target}
          summary={gate.summary}
          contentPreview={gate.contentPreview ?? null}
          expiresAt={gate.expiresAt ?? null}
          detail={gate.detail ?? null}
          onResolved={(result) => onResolved(gate, result)}
        />
        <p className="px-1 pt-3 text-[13px] leading-relaxed text-[var(--text-muted)]">
          Fechar sem decidir mantém a pendência na barra acima do campo.
        </p>
      </div>
    </div>,
    document.body,
  );
}
