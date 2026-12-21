"use client";

import { useEffect, useRef, useState } from "react";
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
  /** Ação clicável (ex.: Analisar confirmação pendente). */
  action?: { label: string; onClick: () => void };
  /** Não some sozinho: confirmação pendente espera a decisão. */
  persistent?: boolean;
}

export interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const TOAST_DEFAULT_MS = 4000;

export interface CoalescedToast {
  /** Toast representativo: o duplicado mais recente (renova o tempo). */
  toast: ToastMessage;
  /** Todos os ids coalescidos; dispensar um dispensa o grupo inteiro. */
  ids: string[];
}

/**
 * Coalesce toasts visíveis com mensagem+tipo idênticos num só. Sem
 * isto, cada retry/fila/recriar empilhava o mesmo aviso na tela.
 * Mantém a posição da primeira ocorrência e os dados da mais recente;
 * o grupo inteiro sai junto no dismiss/expiração, senão o duplicado
 * escondido ressuscitaria quando o representativo sumisse.
 */
export function coalesceToasts(toasts: ToastMessage[]): CoalescedToast[] {
  const groups = new Map<string, CoalescedToast>();
  for (const toast of toasts) {
    const key = `${toast.type}\0${toast.message}`;
    const group = groups.get(key);
    if (group) {
      group.toast = toast;
      group.ids.push(toast.id);
    } else {
      groups.set(key, { toast, ids: [toast.id] });
    }
  }
  return [...groups.values()];
}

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
      {coalesceToasts(toasts).map(({ toast, ids }) => (
        <ToastItem
          key={toast.id}
          toast={toast}
          onDismiss={() => ids.forEach((id) => onDismiss(id))}
        />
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

  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (toast.persistent) return;
    const timer = setTimeout(() => {
      setExiting(true);
      setTimeout(() => onDismissRef.current(toast.id), 200);
    }, duration);
    return () => clearTimeout(timer);
  }, [toast.id, duration, toast.persistent]);

  const dismiss = () => {
    setExiting(true);
    setTimeout(() => onDismissRef.current(toast.id), 200);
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
          {toast.action ? (
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={toast.action.onClick}
              className="mt-2 min-h-11 rounded-xl border border-[var(--selo)]/60 bg-[var(--selo)]/15 px-4 text-xs font-semibold text-[var(--selo)]"
            >
              {toast.action.label}
            </button>
          ) : null}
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
      {toast.persistent ? null : (
        <div
          aria-hidden
          className="plutao-toast-bar absolute bottom-0 left-0 h-0.5 w-full"
          style={{ background: token.color, animationDuration: `${duration}ms` }}
        />
      )}
    </div>
  );
}
