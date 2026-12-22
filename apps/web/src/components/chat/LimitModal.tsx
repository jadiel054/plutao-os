"use client";

import Link from "next/link";

export interface LimitModalProps {
  isOpen: boolean;
  limitData: {
    plan?: string;
    used?: number;
    max?: number | null;
    renews?: string;
    title?: string;
    message?: string;
    action?: { label: string; href: string };
  } | null;
  onClose: () => void;
}

export function LimitModal({ isOpen, limitData, onClose }: LimitModalProps) {
  if (!isOpen) return null;

  const title = limitData?.title || "Você atingiu o limite de mensagens de hoje";
  const message =
    limitData?.message ||
    "Seu plano inclui um limite de mensagens por dia, e ele foi atingido. Suas mensagens voltam amanhã — ou você pode conhecer os planos do Plutão para continuar agora com um limite maior.";
  const action = limitData?.action ?? {
    label: "Conhecer os planos do Plutão",
    href: "/planos",
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-end justify-center p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:items-center">
      <div className="plutao-sheet-up max-h-[calc(100dvh-2rem)] overflow-y-auto bg-[var(--surface-elevated)] border border-[var(--border)] rounded-3xl p-6 sm:p-8 max-w-md w-full text-center space-y-6 relative shadow-2xl ring-1 ring-[var(--selo)]/20">
        {/* Ring Icon */}
        <div className="mx-auto w-16 h-16 rounded-full bg-[var(--selo)]/10 border border-[var(--selo)]/40 flex items-center justify-center shadow-lg shadow-[var(--selo)]/10 ring-8 ring-[var(--selo)]/10">
          <svg
            className="w-8 h-8 text-[var(--selo)]"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"
            />
          </svg>
        </div>

        {/* Title & Description */}
        <div className="space-y-2">
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            {title}
          </h2>
          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
            {message}
          </p>
        </div>

        {/* Usage Pill */}
        {limitData?.max && (
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--base)] border border-[var(--border)] text-xs font-mono text-[var(--text-muted)]">
            <span>Uso de hoje:</span>
            <strong className="text-[var(--selo)]">{limitData.used}/{limitData.max} mensagens</strong>
          </div>
        )}

        {/* Actions */}
        <div className="space-y-2.5 pt-2">
          <Link
            href={action.href}
            className="flex min-h-11 w-full items-center justify-center rounded-2xl bg-[var(--selo)] hover:bg-[var(--accent-hover)] text-[var(--base)] text-xs font-bold transition-all shadow-md text-center cursor-pointer"
          >
            {action.label}
          </Link>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 w-full rounded-2xl border border-[var(--border)] bg-[var(--base)] hover:bg-[var(--surface)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-all cursor-pointer"
          >
            Entendi, continuo amanhã
          </button>
        </div>
      </div>
    </div>
  );
}
