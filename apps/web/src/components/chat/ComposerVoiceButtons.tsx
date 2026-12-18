"use client";

/**
 * Botões de voz do compositor do chat (desenho da seção 6 do registro
 * de sessão): microfone de ditado sempre ao lado; botão Live (ondas)
 * no lugar do Enviar quando o rascunho está vazio. Estados reais vêm
 * do store compartilhado (quem executa é o NixLiveControl embedded);
 * disponibilidade vem de GET /api/nix/live/status — indisponível
 * aparece desabilitado com motivo, nunca falha silenciosa no clique.
 */
import { useEffect, useState } from "react";
import {
  getLiveState,
  subscribeLiveState,
  type LiveStoreState,
} from "@/lib/voice/liveStore";
import { earLabel, phaseLabel } from "@/lib/voice/freeLive";
import type { LiveMode } from "@/lib/voice/liveStatus";

type Availability = { available: boolean; mode?: LiveMode | null; message?: string } | null;

function request(action: "live-toggle" | "assist-toggle" | "live-interrupt"): void {
  window.dispatchEvent(
    new CustomEvent("plutao:nix-voice-orb-request", { detail: { action } })
  );
}

const buttonBase =
  "flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] text-[var(--text-secondary)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] disabled:cursor-not-allowed disabled:opacity-40";

export function useLiveState(): LiveStoreState {
  const [state, setState] = useState<LiveStoreState>(() => getLiveState());
  useEffect(() => subscribeLiveState(setState), []);
  return state;
}

export function ComposerMicButton({ disabled = false }: { disabled?: boolean }) {
  const [listening, setListening] = useState(false);
  useEffect(() => {
    const onState = (event: Event) => {
      setListening(Boolean((event as CustomEvent<{ listening?: boolean }>).detail?.listening));
    };
    window.addEventListener("plutao:nix-assist-state", onState);
    return () => window.removeEventListener("plutao:nix-assist-state", onState);
  }, []);
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => request("assist-toggle")}
      aria-label={listening ? "Parar ditado por voz" : "Ditar mensagem por voz"}
      aria-pressed={listening}
      title={listening ? "Parar ditado" : "Ditar por voz"}
      className={`${buttonBase} ${listening ? "border-[var(--selo)]/60 text-[var(--selo)]" : ""}`}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={listening ? "motion-safe:animate-pulse" : ""}>
        <rect x="9" y="2" width="6" height="12" rx="3" />
        <path d="M5 10a7 7 0 0 0 14 0" />
        <path d="M12 19v3" />
      </svg>
    </button>
  );
}

export function ComposerLiveButton({
  disabled = false,
  variant = "waves",
}: {
  disabled?: boolean;
  /** "call": botão de ligação no topo, ao lado de nova conversa
   * (Jadiel, 2026-12-18) — inicia a conversa por voz real que já
   * existe, sem fingir chamada telefônica. */
  variant?: "waves" | "call";
}) {
  const live = useLiveState();
  const [availability, setAvailability] = useState<Availability>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/nix/live/status", { credentials: "same-origin", cache: "no-store" })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setAvailability({ available: false, message: "Não foi possível verificar a voz em tempo real." });
          return;
        }
        const data = (await res.json()) as { available?: boolean; mode?: LiveMode | null; message?: string };
        if (!cancelled)
          setAvailability({ available: Boolean(data.available), mode: data.mode ?? null, message: data.message });
      })
      .catch(() => {
        if (!cancelled) setAvailability({ available: false, message: "Não foi possível verificar a voz em tempo real." });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const unavailable = availability !== null && !availability.available && live.status === "idle";
  const label =
    live.status === "live"
      ? "Encerrar ligação por voz"
      : live.status === "connecting"
        ? "Conectando conversa por voz…"
        : unavailable
          ? `Conversa por voz indisponível: ${availability?.message ?? ""}`
          : availability?.mode === "free"
            ? "Conversar por voz grátis, por turnos"
            : "Conversar por voz ao vivo";

  return (
    <button
      type="button"
      disabled={disabled || unavailable || availability === null}
      onClick={() => request("live-toggle")}
      aria-label={label}
      aria-pressed={live.status === "live"}
      title={
        unavailable
          ? availability?.message
          : availability?.mode === "free"
            ? "Voz grátis, por turnos"
            : "Voz ao vivo"
      }
      className={`${buttonBase} ${variant === "call" ? "rounded-full border-transparent" : ""} ${
        live.status === "live"
          ? "border-[var(--selo)] bg-[var(--selo)] text-[var(--base)]"
          : live.status === "error"
            ? "border-[var(--danger)]/60 text-[var(--danger)]"
            : "border-[var(--selo)]/50 text-[var(--selo)]"
      }`}
    >
      {variant === "call" ? (
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={live.status === "live" || live.status === "connecting" ? "motion-safe:animate-pulse" : ""}>
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.37 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.33 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
        </svg>
      ) : (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" className={live.status === "live" || live.status === "connecting" ? "motion-safe:animate-pulse" : ""}>
          <path d="M4 10v4" />
          <path d="M8 7v10" />
          <path d="M12 4v16" />
          <path d="M16 7v10" />
          <path d="M20 10v4" />
        </svg>
      )}
    </button>
  );
}

/** Erro do Live inline acima do compositor, com tentar novamente. */
export function ComposerLiveError() {
  const live = useLiveState();
  if (live.status !== "error" || !live.error) return null;
  return (
    <div
      role="alert"
      className="mb-2 flex items-center justify-between gap-3 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-3 py-2 text-xs text-[var(--text-primary)]"
    >
      <span className="min-w-0">{live.error}</span>
      <button
        type="button"
        onClick={() => request("live-toggle")}
        className="min-h-11 shrink-0 rounded-lg border border-[var(--border)] px-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)]"
      >
        Tentar novamente
      </button>
    </div>
  );
}

/**
 * Painel da conversa por voz acima do compositor: fase real, qual
 * ouvido está em uso, transcrição parcial e última troca. No modo
 * grátis nomeia "por turnos" — nunca finge tempo real.
 */
export function ComposerLivePanel() {
  const live = useLiveState();
  if (live.status !== "live" && live.status !== "connecting") return null;
  const free = live.mode === "free";
  return (
    <div
      role="status"
      aria-live="polite"
      className="mb-2 rounded-xl border border-[var(--selo)]/40 bg-[var(--selo)]/10 px-3 py-2 text-xs text-[var(--text-primary)]"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 font-semibold">
          {live.status === "connecting"
            ? "Conectando conversa por voz…"
            : free
              ? phaseLabel(live.phase)
              : "Voz em tempo real ativa"}
        </span>
        <span className="flex shrink-0 gap-2">
          {free && live.phase !== "ouvindo" ? (
            <button
              type="button"
              onClick={() => request("live-interrupt")}
              className="min-h-11 rounded-lg border border-[var(--border)] px-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)]"
            >
              Interromper
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => request("live-toggle")}
            className="min-h-11 rounded-lg border border-[var(--border)] px-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)]"
          >
            Encerrar
          </button>
        </span>
      </div>
      {free ? <p className="mt-1 text-[var(--text-secondary)]">{earLabel(live.ear)}</p> : null}
      {live.partial ? (
        <p className="mt-1 break-words text-[var(--text-secondary)]">Você: {live.partial}</p>
      ) : live.lastUserText ? (
        <p className="mt-1 break-words text-[var(--text-secondary)]">Você: {live.lastUserText}</p>
      ) : null}
      {live.lastReply ? (
        <p className="mt-1 break-words">Nix: {live.lastReply}</p>
      ) : null}
      {free && live.voiceNote ? (
        <p role="note" className="mt-1 break-words text-[var(--warning)]">{live.voiceNote}</p>
      ) : null}
    </div>
  );
}
