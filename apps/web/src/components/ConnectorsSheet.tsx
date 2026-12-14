"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { CONNECTORS_HREF } from "@/lib/connectors/surface";

/**
 * Folha de Conectores do chat: ponteiro, não uma segunda lista.
 *
 * Antes esta folha buscava `/api/connectors` e mantinha estado,
 * interruptores e formulários próprios (e ainda repetia o catálogo em
 * "Explorar") — uma verdade paralela à página Conectores. Agora ela só
 * explica e leva para a superfície única, onde conectar, desconectar,
 * testar e MCP personalizado acontecem com o estado real.
 *
 * Três superfícies: app/APK e navegador mobile abrem como folha
 * inferior com toque ≥44px e nada só-de-hover; no desktop a mesma
 * folha vira diálogo centrado. `plutao-sheet-up` já respeita
 * `prefers-reduced-motion` no CSS global.
 */
export function ConnectorsSheet({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  // Portal para o body: ancestral com transform (transição de página)
  // viraria bloco contentor do fixed e a folha grudaria no documento.
  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col justify-end sm:items-center sm:justify-center sm:p-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/50"
        aria-label="Fechar"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Conectores"
        className="plutao-sheet-up relative z-10 min-w-0 rounded-t-3xl border border-[var(--border)] border-b-0 bg-[var(--surface)] px-4 pt-3 pb-8 shadow-2xl sm:w-full sm:max-w-md sm:rounded-3xl sm:border-b sm:pb-6"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border)] sm:hidden" aria-hidden />
        <div className="flex min-w-0 items-start justify-between gap-3">
          <h2 className="min-w-0 text-sm font-semibold text-[var(--text-primary)]">Conectores</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="plutao-press -mt-2 -mr-2 flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] motion-reduce:transition-none"
          >
            <span aria-hidden>✕</span>
          </button>
        </div>
        <p className="mt-1 text-xs leading-relaxed break-words text-[var(--text-muted)]">
          Conectar, desconectar, testar e adicionar servidor MCP personalizado acontecem na
          página Conectores, com o estado real de cada conta. O agente só usa o que estiver
          conectado lá.
        </p>
        <Link
          href={CONNECTORS_HREF}
          onClick={onClose}
          className="plutao-press mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-[var(--selo)] px-4 text-sm font-semibold text-[var(--base)] motion-reduce:transition-none"
        >
          Abrir Conectores
          <span aria-hidden>→</span>
        </Link>
      </div>
    </div>,
    document.body
  );
}
