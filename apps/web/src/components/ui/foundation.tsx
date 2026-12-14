"use client";

import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Primitivos da fundação visual (UX fatia 0): confirmação única antes de
 * irreversível, estado vazio útil e skeleton. As fatias por página ligam
 * estes componentes nas ações reais; aqui eles nascem reutilizáveis,
 * responsivos (nada corta a 320px) e com toque ≥44px.
 */

export type ConfirmDetail = {
  /** O que a ação faz, em pt-BR simples. */
  does: string;
  /** O que ela NÃO faz — limite explícito. */
  doesNot?: string;
  /** Conta/recurso afetado. */
  target?: string;
  /** Reversível ou não, e como desfazer quando dá. */
  reversible: boolean;
  reversibleNote?: string;
  /** Quem pediu a ação (bot, Nix, você). */
  requestedBy?: string;
};

export function ConfirmDialog({
  open,
  title,
  detail,
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  danger = true,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  detail: ConfirmDetail;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;
  // Portal: ancestral com transform (transição de página) viraria bloco
  // contentor do fixed e o diálogo grudaria no documento, não na tela.
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Fechar" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onCancel} />
      <div className="relative max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-5 shadow-2xl">
        <h2 className="text-base font-semibold text-[var(--text-primary)]">{title}</h2>
        <dl className="mt-3 space-y-2.5 text-xs leading-relaxed">
          <div>
            <dt className="font-semibold text-[var(--text-primary)]">O que faz</dt>
            <dd className="text-[var(--text-secondary)]">{detail.does}</dd>
          </div>
          {detail.doesNot ? (
            <div>
              <dt className="font-semibold text-[var(--text-primary)]">O que não faz</dt>
              <dd className="text-[var(--text-secondary)]">{detail.doesNot}</dd>
            </div>
          ) : null}
          {detail.target ? (
            <div>
              <dt className="font-semibold text-[var(--text-primary)]">Conta/recurso afetado</dt>
              <dd className="break-words text-[var(--text-secondary)]">{detail.target}</dd>
            </div>
          ) : null}
          <div>
            <dt className="font-semibold text-[var(--text-primary)]">Reversível?</dt>
            <dd className={detail.reversible ? "text-[var(--text-secondary)]" : "font-medium text-[var(--danger)]"}>
              {detail.reversible ? "Sim" : "Não — depois de confirmar, não dá para desfazer"}
              {detail.reversibleNote ? ` · ${detail.reversibleNote}` : ""}
            </dd>
          </div>
          {detail.requestedBy ? (
            <div>
              <dt className="font-semibold text-[var(--text-primary)]">Quem pediu</dt>
              <dd className="text-[var(--text-secondary)]">{detail.requestedBy}</dd>
            </div>
          ) : null}
        </dl>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="plutao-press min-h-11 rounded-xl border border-[var(--border-strong)] px-4 text-sm font-medium text-[var(--text-primary)] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className={`plutao-press min-h-11 rounded-xl px-4 text-sm font-semibold disabled:opacity-50 ${
              danger ? "bg-[var(--danger)] text-white" : "bg-[var(--selo)] text-[var(--base)]"
            }`}
          >
            {busy ? "Confirmando…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-5 py-8 text-center">
      <p className="text-sm font-semibold text-[var(--text-primary)]">{title}</p>
      <p className="max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">{description}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`plutao-skeleton rounded-xl bg-[var(--surface)] ${className}`} />;
}

export function SkeletonList({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Carregando" className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-16 w-full" />
      ))}
    </div>
  );
}
