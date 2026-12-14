"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Toast único da fundação visual: confirmação/erro com barra que esvazia
 * e some sozinho. Cores por token (acompanham a paleta), offset acima da
 * barra inferior no celular para nunca cobri-la.
 */

export type ToastType = "success" | "error" | "warning" | "info";

export interface ToastMessage {
  id: string;
  type: ToastType;
  title?: string;
  message: string;
  /** Tempo até sumir sozinho (ms). Padrão 4000. */
  durationMs?: number;
}

export interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const TOAST_DEFAULT_MS = 4000;

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  // Portal para o body: a transição de página (.plutao-page-in) anima
  // transform no ancestral e vira bloco contentor dos position:fixed —
  // sem portal, o toast "fixed" grudava no fim do documento (fora da
  // tela em página longa) e parecia que não aparecia.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return createPortal(
    <div className="pointer-events-none fixed inset-x-4 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-[9999] flex flex-col gap-2 md:inset-x-auto md:right-4 md:bottom-4 md:w-full md:max-w-sm">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>,
    document.body,
  );
}

const TYPE_TOKEN: Record<ToastType, { color: string; icon: string }> = {
  success: { color: "var(--success)", icon: "✓" },
  error: { color: "var(--danger)", icon: "✕" },
  warning: { color: "var(--warning)", icon: "!" },
  info: { color: "var(--selo)", icon: "i" },
};

function ToastItem({ toast, onDismiss }: { toast: ToastMessage; onDismiss: (id: string) => void }) {
  const [exiting, setExiting] = useState(false);
  const duration = toast.durationMs ?? TOAST_DEFAULT_MS;
  const token = TYPE_TOKEN[toast.type];

  useEffect(() => {
    const timer = setTimeout(() => {
      setExiting(true);
      setTimeout(() => onDismiss(toast.id), 200);
    }, duration);
    return () => clearTimeout(timer);
  }, [toast.id, onDismiss, duration]);

  const dismiss = () => {
    setExiting(true);
    setTimeout(() => onDismiss(toast.id), 200);
  };

  return (
    <div
      role={toast.type === "error" ? "alert" : "status"}
      className={`pointer-events-auto relative overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-xl transition-all duration-200 ${
        exiting ? "translate-y-2 opacity-0" : "translate-y-0 opacity-100"
      }`}
    >
      <div className="flex items-start gap-3 p-3.5">
        <span
          aria-hidden
          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold"
          style={{ color: token.color, border: `1.5px solid ${token.color}` }}
        >
          {token.icon}
        </span>
        <div className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--text-primary)]">
          {toast.title && <div className="mb-0.5 font-semibold">{toast.title}</div>}
          <div className="break-words">{toast.message}</div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="-m-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-sm text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          aria-label="Fechar notificação"
        >
          ✕
        </button>
      </div>
      <div
        aria-hidden
        className="plutao-toast-bar absolute bottom-0 left-0 h-0.5 w-full"
        style={{ background: token.color, animationDuration: `${duration}ms` }}
      />
    </div>
  );
}
