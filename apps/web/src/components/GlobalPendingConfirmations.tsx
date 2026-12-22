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
  createdAt?: string | null;
};

type WriteGate = ApprovalReviewGate & { createdAt?: string | null };

export type PendingConfirmation = {
  type: "write" | "run";
  id: string;
  createdAt: string | null;
};

function createdAtMs(value: string | null | undefined): number {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Fila única de confirmações visíveis (não-snoozed), mais recente
 * primeiro — write e run disputam só por createdAt, sem prioridade
 * de tipo: login novo abre antes de write antigo.
 */
export function visibleConfirmationQueue(
  writeGates: Array<{ id: string; createdAt?: string | null }>,
  runGates: Array<{ id: string; createdAt?: string | null }>,
  snoozedIds: ReadonlySet<string>
): PendingConfirmation[] {
  return [
    ...writeGates.map(
      (g): PendingConfirmation => ({ type: "write", id: g.id, createdAt: g.createdAt ?? null })
    ),
    ...runGates.map(
      (g): PendingConfirmation => ({ type: "run", id: g.id, createdAt: g.createdAt ?? null })
    ),
  ]
    .filter((item) => !snoozedIds.has(item.id))
    .sort((a, b) => createdAtMs(b.createdAt) - createdAtMs(a.createdAt));
}

/** Próxima confirmação a abrir: a mais recente da fila visível. */
export function selectNextConfirmation(
  writeGates: Array<{ id: string; createdAt?: string | null }>,
  runGates: Array<{ id: string; createdAt?: string | null }>,
  snoozedIds: ReadonlySet<string>
): PendingConfirmation | null {
  return visibleConfirmationQueue(writeGates, runGates, snoozedIds)[0] ?? null;
}

/**
 * Confirmar uma espera de login é o card seguro/manual — na folha ele
 * aparece abaixo; se não aparecer (card invisível), o caminho nomeado
 * é abrir a conversa/sala onde a espera vive. Nunca só "Rejeitar".
 */
export function runGateConfirmTarget(gate: {
  kind: string;
  conversationId: string | null;
  botId: string | null;
}): { heading: string; href: string | null; linkLabel: string | null } {
  const heading =
    gate.kind === "manual_login"
      ? "Confirmar — login manual no navegador"
      : gate.kind === "login_code"
        ? "Confirmar — entrar com código no card seguro"
        : gate.kind === "login_password"
          ? "Confirmar — entrar no card seguro"
          : "Confirmar — concluir esta espera na conversa";
  if (gate.botId) {
    return {
      heading,
      href: `/escritorio/${encodeURIComponent(gate.botId)}`,
      linkLabel: "Abrir a sala do bot para confirmar o login",
    };
  }
  if (gate.conversationId) {
    return {
      heading,
      href: `/chat?conversation=${encodeURIComponent(gate.conversationId)}`,
      linkLabel: "Abrir a conversa para confirmar o login",
    };
  }
  return { heading, href: null, linkLabel: null };
}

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
  const [writeGates, setWriteGates] = useState<WriteGate[]>([]);
  const [runGates, setRunGates] = useState<RunGate[]>([]);
  const [snoozedIds, setSnoozedIdsState] = useState<ReadonlySet<string>>(() => {
    try { return new Set(JSON.parse(sessionStorage.getItem("plutao-snoozed-confirmations") ?? "[]")); } catch { return new Set(); }
  });
  const setSnoozedIds = (ids: ReadonlySet<string>) => {
    setSnoozedIdsState(ids);
    try { sessionStorage.setItem("plutao-snoozed-confirmations", JSON.stringify([...ids])); } catch {}
  };
  const [runReviewId, setRunReviewId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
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
        writeGates?: WriteGate[];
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
    }, 2000);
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
  const visibleQueue = visibleConfirmationQueue(writeGates, runGates, snoozedIds);
  const visibleIds = visibleQueue.map((item) => item.id);
  const sheetOpen = Boolean(review.reviewGate || runReviewId);
  const runReview = runGates.find((g) => g.id === runReviewId) ?? null;

  const openFirst = () => {
    const next = selectNextConfirmation(writeGates, runGates, snoozedIds);
    if (!next) return;
    if (next.type === "write") review.open(next.id);
    else setRunReviewId(next.id);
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
    if (cancelling) return;
    setCancelling(true); setCancelError(null);
    try {
      const res = await fetch("/api/confirmations/cancel", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gateId: gate.id }),
      });
      if (res.status === 409) {
        setCancelError("Esta espera já mudou de estado — nada foi cancelado agora. Relendo a lista.");
        void refresh(); return;
      }
      if (!res.ok) throw new Error("cancel failed");
      setRunReviewId(null); void refresh();
    } catch {
      setCancelError("Não consegui cancelar agora. A espera continua aberta — tente de novo.");
    } finally { setCancelling(false); }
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
      {runReview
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
              <div className="plutao-sheet-up relative max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-[1.75rem] border border-[var(--selo)]/30 bg-[linear-gradient(160deg,color-mix(in_srgb,var(--surface-elevated)_93%,var(--selo)_7%),var(--surface-elevated)_42%)] p-4 shadow-[0_28px_70px_color-mix(in_srgb,var(--base)_78%,transparent)] sm:p-5">
                <div className="mb-4 flex items-start justify-between gap-3 px-1">
                  <div className="min-w-0">
                    <p className="text-[11px] font-extrabold tracking-[0.14em] text-[var(--selo)] uppercase">
                      Confirmação pendente
                    </p>
                    <h2 className="mt-1 text-base font-bold tracking-[-0.01em] text-[var(--text-primary)]">
                      Analisar confirmação
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRunReviewId(null)}
                    aria-label="Fechar"
                    className="plutao-press flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[color-mix(in_srgb,var(--surface)_72%,transparent)] text-sm text-[var(--text-secondary)] transition hover:border-[var(--selo)]/55 hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] cursor-pointer"
                  >
                    ✕
                  </button>
                </div>
                {runReview.objective ? (
                  <p className="mb-3 rounded-2xl border border-[var(--border)] bg-[color-mix(in_srgb,var(--base)_72%,transparent)] px-3.5 py-3 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-bold text-[var(--text-primary)]">Tarefa:</span>{" "}
                    {runReview.objective}
                  </p>
                ) : null}
                {/* Confirmar = o próprio card (guardar/usar login, assumir
                    e devolver), nomeado mesmo se o card não aparecer aqui;
                    rejeitar = cancelar a espera por identidade. */}
                {(() => {
                  const confirm = runGateConfirmTarget(runReview);
                  return (
                    <div
                      data-testid="run-gate-confirm"
                      className="mb-3 rounded-2xl border border-[var(--selo)]/40 bg-[color-mix(in_srgb,var(--selo)_8%,transparent)] px-3.5 py-3"
                    >
                      <p className="text-[13px] font-bold text-[var(--text-primary)]">
                        {confirm.heading}
                      </p>
                      <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                        Confirme pelo card seguro/manual abaixo. Se ele não
                        aparecer aqui, a espera continua aberta na conversa —
                        abra por este caminho para confirmar:
                      </p>
                      {confirm.href && confirm.linkLabel ? (
                        <a
                          href={confirm.href}
                          data-testid="run-gate-confirm-link"
                          className="plutao-press mt-2 inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--selo)] px-5 text-[13px] font-bold text-[var(--base)] transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)]"
                        >
                          {confirm.linkLabel}
                        </a>
                      ) : (
                        <p className="mt-2 text-[13px] font-semibold text-[var(--text-primary)]">
                          Estado: aguardando você confirmar na conversa desta
                          tarefa.
                        </p>
                      )}
                    </div>
                  );
                })()}
                {runReview.conversationId ? (
                  <>
                    <SecureCredentialCard
                      conversationId={runReview.conversationId}
                      preferredBotId={runReview.botId}
                    />
                    <ComputerInterventionCard
                      conversationId={runReview.conversationId}
                      preferredBotId={runReview.botId}
                    />
                  </>
                ) : null}
                {cancelError ? (
                  <p role="alert" className="mt-3 rounded-2xl border border-red-400/35 bg-red-500/10 px-3.5 py-3 text-[13px] leading-relaxed text-red-200">
                    {cancelError}
                  </p>
                ) : null}
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => void cancelRunGate(runReview)}
                  className="plutao-press mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-full border border-red-400/45 bg-red-500/10 px-5 text-[13px] font-bold text-red-200 transition hover:bg-red-500/16 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-300 disabled:cursor-wait disabled:opacity-60 cursor-pointer"
                >
                  {cancelling ? "Cancelando…" : "Rejeitar — cancelar esta espera"}
                </button>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
