"use client";

/**
 * Confirmação em qualquer tela (spec do Jadiel, 2026-12-20): dentro do
 * chat ou da sala o card aparece na conversa; em outra tela, página ou
 * aba aparece o toast — clicando, abre a descrição com confirmar e
 * rejeitar funcionando ali, igual ao card. Nada pela metade.
 *
 * Montado uma vez no layout (app). Poll curto; erro de leitura mantém
 * a última lista (pendência não some por falha), 401 limpa em silêncio.
 * Três superfícies: toast acima da barra inferior no app/mobile,
 * canto inferior no desktop; folha inferior no toque, modal no desktop.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { createPortal } from "react-dom";
import { ToastContainer, type ToastMessage } from "@/components/Toast";
import {
  ApprovalReviewSheet,
  useApprovalReview,
  type ApprovalReviewGate,
} from "@/components/ApprovalReview";
import { SecureCredentialCard } from "@/components/SecureCredentialCard";
import { ComputerInterventionCard } from "@/components/ComputerInterventionCard";

type RunGate = {
  id: string;
  kind: string;
  platform: string | null;
  conversationId: string | null;
  botId: string | null;
  objective: string;
};

/** Rotas onde o card já vive na conversa (toast duplicaria). */
export function confirmationToastSuppressed(pathname: string | null): boolean {
  if (!pathname) return true;
  return (
    pathname === "/chat" ||
    pathname.startsWith("/chat/") ||
    pathname.startsWith("/escritorio/") ||
    pathname.startsWith("/bots/")
  );
}

export function GlobalPendingConfirmations() {
  const pathname = usePathname();
  const [writeGates, setWriteGates] = useState<ApprovalReviewGate[]>([]);
  const [runGates, setRunGates] = useState<RunGate[]>([]);
  const [snoozedIds, setSnoozedIds] = useState<ReadonlySet<string>>(new Set());
  const [runReviewId, setRunReviewId] = useState<string | null>(null);
  const review = useApprovalReview(writeGates);
  const mountedRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/confirmations/pending", { cache: "no-store" });
      if (res.status === 401) {
        if (mountedRef.current) {
          setWriteGates([]);
          setRunGates([]);
        }
        return;
      }
      if (!res.ok) return; // mantém a última lista
      const data = (await res.json()) as {
        writeGates?: ApprovalReviewGate[];
        runGates?: RunGate[];
      };
      if (!mountedRef.current) return;
      setWriteGates(Array.isArray(data.writeGates) ? data.writeGates : []);
      setRunGates(Array.isArray(data.runGates) ? data.runGates : []);
    } catch {
      /* mantém a última lista */
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 5000);
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refresh]);

  const pendingIds = [
    ...writeGates.map((g) => g.id),
    ...runGates.map((g) => g.id),
  ];
  const visibleIds = pendingIds.filter((id) => !snoozedIds.has(id));
  const sheetOpen = Boolean(review.reviewGate || runReviewId);
  const runReview = runGates.find((g) => g.id === runReviewId) ?? null;

  const openFirst = () => {
    if (writeGates.length > 0) review.open(writeGates[0].id);
    else if (runGates.length > 0) setRunReviewId(runGates[0].id);
  };

  const toasts: ToastMessage[] =
    !confirmationToastSuppressed(pathname) && !sheetOpen && visibleIds.length > 0
      ? [
          {
            id: "global-pending-confirmations",
            type: "warning",
            title: "Confirmação pendente",
            message:
              visibleIds.length === 1
                ? "Uma tarefa precisa da sua confirmação."
                : `${visibleIds.length} tarefas precisam da sua confirmação.`,
            persistent: true,
            action: { label: "Analisar", onClick: openFirst },
          },
        ]
      : [];

  const cancelRunGate = async (gate: RunGate) => {
    if (!gate.conversationId) return;
    await fetch(
      `/api/computer/${encodeURIComponent(gate.conversationId)}/gate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel", gateId: gate.id }),
      }
    ).catch(() => null);
    setRunReviewId(null);
    void refresh();
  };

  return (
    <>
      <ToastContainer
        toasts={toasts}
        onDismiss={() => setSnoozedIds(new Set(pendingIds))}
      />
      <ApprovalReviewSheet
        gate={review.reviewGate}
        position={review.position}
        total={review.total}
        onClose={review.close}
        onResolved={(gate) => {
          review.advanceAfter(gate.id);
          void refresh();
        }}
      />
      {runReview?.conversationId
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Analisar confirmação"
              className="fixed inset-0 z-[100] flex items-end justify-center p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:items-center sm:p-4"
            >
              <button
                type="button"
                aria-label="Fechar análise"
                onClick={() => setRunReviewId(null)}
                className="absolute inset-0 bg-black/60 backdrop-blur-sm cursor-pointer"
              />
              <div className="plutao-sheet-up relative max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-3 shadow-2xl sm:p-4">
                <div className="mb-3 flex items-center justify-between gap-3 px-1">
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Analisar confirmação
                  </h2>
                  <button
                    type="button"
                    onClick={() => setRunReviewId(null)}
                    aria-label="Fechar"
                    className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--border)] text-sm text-[var(--text-secondary)]"
                  >
                    ✕
                  </button>
                </div>
                {runReview.objective ? (
                  <p className="px-1 pb-2 text-xs text-[var(--text-muted)]">
                    Tarefa: {runReview.objective}
                  </p>
                ) : null}
                {/* Confirmar = o próprio card (guardar/usar login, assumir
                    e devolver); rejeitar = cancelar a espera por identidade. */}
                <SecureCredentialCard
                  conversationId={runReview.conversationId}
                  preferredBotId={runReview.botId}
                />
                <ComputerInterventionCard
                  conversationId={runReview.conversationId}
                  preferredBotId={runReview.botId}
                />
                <button
                  type="button"
                  onClick={() => void cancelRunGate(runReview)}
                  className="mt-3 min-h-11 w-full rounded-xl border border-red-500/50 px-4 text-sm font-semibold text-red-300"
                >
                  Rejeitar — cancelar esta espera
                </button>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
