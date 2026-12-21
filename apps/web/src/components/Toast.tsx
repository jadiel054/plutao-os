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
    <div className="pointer-events-none fixed inset-x-3 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-[9999] flex flex-col gap-2 sm:inset-x-4 md:inset-x-auto md:right-5 md:bottom-5 md:w-full md:max-w-[24rem]">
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
      className={`plutao-stagger-in pointer-events-auto relative overflow-hidden rounded-[1.35rem] border backdrop-blur-sm transition-all duration-200 ${
        exiting ? "translate-y-2 opacity-0" : "translate-y-0 opacity-100"
      }`}
      style={{
        borderColor: toast.persistent
          ? "color-mix(in srgb, var(--selo) 46%, var(--border-strong))"
          : "var(--border-strong)",
        background:
          "linear-gradient(145deg, color-mix(in srgb, var(--surface-elevated) 94%, var(--selo) 6%), var(--surface-elevated))",
        boxShadow: toast.persistent
          ? "0 22px 55px color-mix(in srgb, var(--base) 72%, transparent), 0 0 0 1px color-mix(in srgb, var(--selo) 12%, transparent), 0 12px 34px color-mix(in srgb, var(--selo) 16%, transparent)"
          : "0 18px 44px color-mix(in srgb, var(--base) 62%, transparent)",
      }}
    >
      <span
        aria-hidden
        className="absolute inset-y-0 left-0 w-1"
        style={{
          background: `linear-gradient(180deg, color-mix(in srgb, ${token.color} 72%, white), ${token.color})`,
        }}
      />
      <div className="flex items-start gap-3 py-3.5 pr-2.5 pl-4 sm:py-4 sm:pl-5">
        <span
          aria-hidden
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-black shadow-inner"
          style={{
            color: "var(--base)",
            background: `linear-gradient(145deg, color-mix(in srgb, ${token.color} 78%, white), ${token.color})`,
            boxShadow: `0 7px 18px color-mix(in srgb, ${token.color} 32%, transparent), inset 0 1px 0 rgba(255,255,255,.45)`,
          }}
        >
          {token.icon}
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          {toast.title && (
            <div className="text-[13px] leading-tight font-bold tracking-[-0.01em] text-[var(--text-primary)]">
              {toast.title}
            </div>
          )}
          <div className="mt-1 text-[13px] leading-relaxed break-words text-[var(--text-secondary)]">
            {toast.message}
          </div>
          {toast.action ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={toast.action.onClick}
                className="plutao-press inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full bg-[linear-gradient(135deg,var(--user-gradient-start),var(--user-gradient-end))] px-5 text-[13px] font-extrabold whitespace-nowrap text-[var(--base)] shadow-[0_10px_24px_color-mix(in_srgb,var(--selo)_30%,transparent)] transition md:hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] sm:flex-none sm:min-w-32 cursor-pointer"
              >
                {toast.action.label}
                <span aria-hidden className="text-base leading-none">→</span>
              </button>
              <button
                type="button"
                onClick={dismiss}
                className="plutao-press inline-flex min-h-11 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[color-mix(in_srgb,var(--surface)_72%,transparent)] px-4 text-[13px] font-semibold whitespace-nowrap text-[var(--text-secondary)] transition hover:border-[var(--selo)]/55 hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] cursor-pointer"
              >
                Depois
              </button>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="plutao-press -mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm text-[var(--text-muted)] transition-colors hover:bg-[var(--surface)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] cursor-pointer"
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
