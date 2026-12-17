"use client";

/**
 * Palco Live: tela cheia com orbe central reagindo ao estado,
 * transcrição ao vivo e controles claros — padrão dos prints de
 * referência que o Jadiel mandou, identidade noite índigo + âmbar.
 *
 * Reusa o motor existente (Live grátis por turnos ou realtime):
 * quem executa continua sendo o NixLiveControl embedded; aqui só
 * lê o store compartilhado e comanda pelos mesmos eventos da orbe.
 * Minimizar esconde o palco sem encerrar a sessão (o painel do
 * compositor continua sendo a entrada). Três superfícies: app/APK e
 * navegador mobile em tela cheia com safe-area; desktop centrado
 * com largura máxima, Esc minimiza.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useLiveState } from "./ComposerVoiceButtons";
import { earLabel } from "@/lib/voice/freeLive";
import { PersonaAvatar, type PersonaAvatarState } from "@/components/personalization/PersonaAvatar";
import { useAgentAvatar } from "@/lib/preferences/useAgentAvatar";
import {
  liveStageControls,
  orbMood,
  orbMoodLabel,
  shouldShowLiveStage,
  type OrbMood,
} from "@/lib/voice/liveStage";

function request(action: "live-toggle" | "live-interrupt" | "live-mute-toggle"): void {
  window.dispatchEvent(
    new CustomEvent("plutao:nix-voice-orb-request", { detail: { action } })
  );
}

const ORB_CLASS: Record<OrbMood, string> = {
  conectando: "plutao-orb plutao-orb--conectando",
  ouvindo: "plutao-orb plutao-orb--ouvindo",
  pensando: "plutao-orb plutao-orb--pensando",
  falando: "plutao-orb plutao-orb--falando",
  mutado: "plutao-orb plutao-orb--mutado",
  erro: "plutao-orb plutao-orb--erro",
};

const ORB_AVATAR_STATE: Record<OrbMood, PersonaAvatarState> = {
  conectando: "thinking",
  ouvindo: "listening",
  pensando: "thinking",
  falando: "speaking",
  mutado: "muted",
  erro: "muted",
};

const controlBase =
  "flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)]/80 px-4 text-sm font-semibold text-[var(--text-primary)] backdrop-blur transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)]";

export function LiveVoiceStage() {
  const live = useLiveState();
  const agent = useAgentAvatar();
  const [minimized, setMinimized] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  // Sessão nova reabre o palco; minimizar vale só para esta sessão.
  useEffect(() => {
    if (live.status === "idle") setMinimized(false);
  }, [live.status]);

  useEffect(() => {
    if (minimized || !shouldShowLiveStage(live.status)) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMinimized(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [minimized, live.status]);

  if (!mounted || minimized || !shouldShowLiveStage(live.status)) return null;

  const mood = orbMood(live);
  const controls = liveStageControls(live);
  const free = live.mode === "free";
  const transcript = live.partial || live.lastUserText;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Conversa por voz com ${agent.name}`}
      className="fixed inset-0 z-[90] flex flex-col bg-[var(--base)] text-[var(--text-primary)]"
      style={{
        backgroundImage:
          "radial-gradient(60% 45% at 50% 38%, color-mix(in srgb, var(--selo) 22%, transparent), transparent 70%)",
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <header className="flex items-center justify-between px-4 py-3 sm:px-6">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{agent.name}</p>
          <p className="truncate text-xs text-[var(--text-muted)]">
            {free ? "Conversa por voz grátis, por turnos" : "Conversa por voz em tempo real"}
            {free && live.ear ? ` · ${earLabel(live.ear)}` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setMinimized(true)}
          aria-label="Minimizar palco de voz (a conversa continua)"
          className={controlBase}
        >
          Minimizar
        </button>
      </header>

      <main className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-y-auto px-4 py-4 sm:px-6">
        <div className={ORB_CLASS[mood]} aria-hidden="true">
          {/* O orbe segue o avatar selecionado: imagem no centro,
              anel/brilho do palco por cima, estado animado por código. */}
          <PersonaAvatar
            avatar={agent.avatar}
            size={132}
            state={ORB_AVATAR_STATE[mood]}
            fallbackLabel={agent.name}
          />
        </div>
        <p role="status" aria-live="polite" className="text-center text-base font-medium">
          {orbMoodLabel(mood, live.mode)}
        </p>

        <div className="w-full max-w-xl space-y-3 text-center">
          {transcript ? (
            <p className="break-words text-sm text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">Você: </span>
              {transcript}
              {live.partial ? <span aria-hidden="true">…</span> : null}
            </p>
          ) : null}
          {live.lastReply ? (
            <p className="break-words text-sm">
              <span className="font-semibold text-[var(--selo)]">{agent.name}: </span>
              {live.lastReply}
            </p>
          ) : null}
          {free && live.latencyNote ? (
            <p className="break-words text-xs text-[var(--text-muted)]">
              {live.latencyNote}
            </p>
          ) : null}
          {free && live.voiceNote ? (
            <p role="note" className="break-words text-xs text-[var(--warning)]">
              {live.voiceNote}
            </p>
          ) : null}
          {live.status === "error" && live.error ? (
            <p role="alert" className="break-words text-sm text-[var(--danger)]">
              {live.error}
            </p>
          ) : null}
        </div>
      </main>

      <footer className="flex flex-wrap items-center justify-center gap-3 px-4 pb-6 pt-2 sm:px-6">
        {controls.showMute ? (
          <button
            type="button"
            onClick={() => request("live-mute-toggle")}
            aria-pressed={live.muted}
            aria-label={live.muted ? "Desmutar microfone" : "Mutar microfone"}
            className={`${controlBase} ${live.muted ? "border-[var(--selo)] text-[var(--selo)]" : ""}`}
          >
            {live.muted ? "Desmutar" : "Mutar"}
          </button>
        ) : null}
        {controls.showInterrupt ? (
          <button
            type="button"
            onClick={() => request("live-interrupt")}
            aria-label={`Interromper a fala de ${agent.name}`}
            className={controlBase}
          >
            Interromper
          </button>
        ) : null}
        {live.status === "error" ? (
          <button
            type="button"
            onClick={() => request("live-toggle")}
            className={controlBase}
          >
            Tentar novamente
          </button>
        ) : null}
        {controls.showEnd ? (
          <button
            type="button"
            onClick={() => request("live-toggle")}
            aria-label="Encerrar conversa por voz"
            className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-[var(--danger)]/60 bg-[var(--danger)]/15 px-5 text-sm font-semibold text-[var(--text-primary)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)]"
          >
            Encerrar
          </button>
        ) : null}
      </footer>
    </div>,
    document.body
  );
}
