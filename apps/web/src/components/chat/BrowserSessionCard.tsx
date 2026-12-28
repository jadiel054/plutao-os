"use client";
/* Quadro real chega como data URL de screencast — next/image não otimiza data URLs. */
/* eslint-disable @next/next/no-img-element */

/**
 * Card do navegador dentro do chat (referências do Jadiel, 2026-12-15):
 * ícone globo, título "Navegador", estado real da sessão, prévia da tela
 * real quando há quadro e botão grande "Abrir navegador" para a tela
 * cheia (/navegador). Sem quadro ainda: "aguardando tela" honesto —
 * nunca prévia falsa.
 *
 * Fonte dos dados (Frente A, já em produção): estado durável da sessão
 * via GET /api/computer/:id/session (poll leve) e quadro real via SSE
 * /api/computer/:id/screen/stream — o mesmo canal do workspace, aberto
 * só quando a sessão está pronta, com a prévia atualizada no máximo a
 * cada 1,5s para não pesar em celular fraco.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { deriveBrowserCardView } from "@/lib/chat/floatingPresence";
import { GATE_CHANGED_EVENT } from "@/components/chat/usePendingGate";
import type { PendingGateDto } from "@/lib/chat/credentialCardView";

export type BrowserSessionPresence = {
  /** false até a primeira leitura real — nunca dizer "desligado" antes. */
  loaded: boolean;
  status: string | null;
  controller: "agent" | "human" | "unknown" | null;
  frameSrc: string;
  /** Quando o último quadro real chegou (presença: quadro vence poll). */
  frameAt?: number | null;
  /**
   * Gate/run da MESMA conversa, lidos junto da sessão: o card do chat
   * principal não recebia o gate e dizia "sessão pronta/desligado"
   * com o card de login esperando (bateria E).
   */
  gateLoaded?: boolean;
  gatePending?: boolean;
  waitingLogin?: boolean;
  gateKind?: string | null;
  gatePlatform?: string | null;
  runStatus?: string | null;
  lastGateClosed?: { outcome: string; at: string } | null;
  /** Sessão genérica em outra conversa (null = vaga livre/desta). */
  elsewhere?: {
    conversationId: string | null;
    blockedBy: "other_user" | "human" | "active" | null;
    canTransfer: boolean;
  } | null;
};

const EMPTY: BrowserSessionPresence = { loaded: false, status: null, controller: null, frameSrc: "", frameAt: null, gateLoaded: false, gatePending: false, waitingLogin: false, gateKind: null, gatePlatform: null, runStatus: null, lastGateClosed: null, elsewhere: null };
const FRAME_MIN_INTERVAL_MS = 1500;

/**
 * Observa a sessão de navegador da conversa (sem criar sessão nenhuma:
 * só lê estado e, com sessão pronta, assina o quadro real).
 */
export function useBrowserSessionPresence(
  conversationId: string | null,
  enabled: boolean
): BrowserSessionPresence {
  const [presence, setPresence] = useState<BrowserSessionPresence>(EMPTY);
  const esRef = useRef<EventSource | null>(null);
  const lastFrameAtRef = useRef(0);
  const statusRef = useRef<string | null>(null);

  const stopStream = useCallback(() => {
    esRef.current?.close();
    esRef.current = null;
  }, []);

  const startStream = useCallback(
    (id: string) => {
      if (esRef.current || typeof EventSource === "undefined") return;
      const es = new EventSource(
        `/api/computer/${encodeURIComponent(id)}/screen/stream?viewer=preview`
      );
      esRef.current = es;
      es.addEventListener("frame", (msg) => {
        // Quadro tardio depois de encerrar não ressuscita o card.
        if (statusRef.current !== "ready" && statusRef.current !== "creating") return;
        const now = Date.now();
        if (now - lastFrameAtRef.current < FRAME_MIN_INTERVAL_MS) return;
        try {
          const data = JSON.parse((msg as MessageEvent).data) as { data?: string };
          if (!data?.data) return;
          lastFrameAtRef.current = now;
          const src = `data:image/jpeg;base64,${data.data}`;
          setPresence((prev) => (prev.frameSrc === src ? prev : { ...prev, frameSrc: src, frameAt: now }));
        } catch {
          /* quadro corrompido é ignorado */
        }
      });
      es.addEventListener("bye", () => stopStream());
      es.addEventListener("error", () => {
        stopStream();
        // Canal ainda na instância que ligou: tentar de novo sozinho
        // enquanto a sessão estiver viva (sem isso a prévia nunca vinha).
        if (statusRef.current === "ready" || statusRef.current === "creating") {
          window.setTimeout(() => {
            if (statusRef.current === "ready" || statusRef.current === "creating") {
              startStream(id);
            }
          }, 3000);
        }
      });
    },
    [stopStream]
  );

  useEffect(() => {
    stopStream();
    statusRef.current = null;
    setPresence(EMPTY);
    if (!enabled || !conversationId) return;
    let cancelled = false;

    const poll = async () => {
      try {
        const res = await fetch(
          `/api/computer/${encodeURIComponent(conversationId)}/session`,
          { cache: "no-store" }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          session?: {
            status?: string | null;
            controller?: string | null;
            elsewhere?: BrowserSessionPresence["elsewhere"];
          };
          controller?: string | null;
        };
        const status = data.session?.status ?? null;
        const rawController = data.controller ?? data.session?.controller ?? null;
        const controller =
          rawController === "agent" || rawController === "human" || rawController === "unknown"
            ? rawController
            : null;
        statusRef.current = status;
        setPresence((prev) => ({
          ...prev,
          loaded: true,
          status,
          controller,
          elsewhere: data.session?.elsewhere ?? null,
          // Quadro só vale para sessão viva; encerrada limpa a prévia.
          frameSrc: status === "ready" || status === "reconnecting" ? prev.frameSrc : "",
          frameAt: status === "ready" || status === "reconnecting" ? prev.frameAt : null,
        }));
        if (status === "ready") startStream(conversationId);
        else stopStream();
      } catch {
        /* rede: o próximo poll tenta de novo */
      }
    };

    const pollGate = async () => {
      try {
        const res = await fetch(
          `/api/computer/${encodeURIComponent(conversationId)}/gate`,
          { cache: "no-store" }
        );
        if (cancelled) return;
        if (res.ok) {
          const dto = (await res.json()) as PendingGateDto;
          if (cancelled) return;
          setPresence((prev) => ({
            ...prev,
            gateLoaded: true,
            gatePending: Boolean(dto.gate),
            waitingLogin: Boolean(dto.gate),
            gateKind: dto.gate?.kind ?? null,
            gatePlatform: dto.gate?.platform ?? null,
            runStatus: dto.run?.status ?? null,
            lastGateClosed: dto.lastGateClosed ?? null,
          }));
          return;
        }
      } catch {
        /* rede: o próximo poll tenta de novo */
      }
      if (!cancelled) setPresence((prev) => ({ ...prev, gateLoaded: true }));
    };

    void poll();
    void pollGate();
    const interval = window.setInterval(() => {
      void poll();
      void pollGate();
    }, 5000);
    const onGateChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string | null }>).detail;
      if (!detail?.conversationId || detail.conversationId === conversationId) {
        void poll();
        void pollGate();
      }
    };
    window.addEventListener(GATE_CHANGED_EVENT, onGateChanged);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener(GATE_CHANGED_EVENT, onGateChanged);
      stopStream();
    };
  }, [conversationId, enabled, startStream, stopStream]);

  return presence;
}

type CardProps = {
  session: BrowserSessionPresence;
  /** Ação de navegador executando no turno corrente. */
  browserToolExecuting: boolean;
  onOpen: () => void;
};

export function BrowserSessionCard({ session, browserToolExecuting, onOpen }: CardProps) {
  const view = deriveBrowserCardView({
    sessionStatus: session.status,
    controller: session.controller,
    hasFrame: Boolean(session.frameSrc),
    frameAt: session.frameAt,
    browserToolExecuting,
    loaded: session.loaded && session.gateLoaded !== false,
    gatePending: session.gatePending,
    waitingLogin: session.waitingLogin,
    gateKind: session.gateKind,
    gatePlatform: session.gatePlatform,
    runStatus: session.runStatus,
    lastGateClosed: session.lastGateClosed,
    elsewhere: Boolean(session.elsewhere),
  });
  if (!view.visible) return null;

  return (
    <section
      aria-label="Navegador"
      className="overflow-hidden rounded-3xl border border-[var(--border-strong)] bg-[var(--surface-elevated)]/80 p-4 shadow-lg shadow-black/20"
    >
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/20 text-indigo-300">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
          </svg>
        </span>
        <div className="min-w-0">
          <h3 className="text-base font-semibold leading-tight text-[var(--text-primary)]">
            Navegador
          </h3>
          <p className="truncate text-sm leading-tight text-[var(--text-secondary)]" role="status" aria-live="polite">
            {view.statusLabel}
          </p>
        </div>
        <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-[var(--selo)] motion-safe:animate-pulse" aria-hidden />
      </div>

      <div className="mt-3 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--base)]">
        {view.hasFrame ? (
          <img
            src={session.frameSrc}
            alt="Tela real do navegador"
            className="aspect-video w-full object-cover object-top"
            draggable={false}
          />
        ) : (
          <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 px-4 text-center">
            <span className="h-2 w-2 rounded-full bg-[var(--selo)] motion-safe:animate-pulse" aria-hidden />
            <p className="text-sm text-[var(--text-muted)]">{view.framePlaceholder}</p>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onOpen}
        className="mt-3 flex min-h-12 w-full items-center justify-center rounded-full bg-[var(--selo)] px-6 text-base font-semibold text-[var(--base)] transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)]"
      >
        Abrir navegador
      </button>
    </section>
  );
}
