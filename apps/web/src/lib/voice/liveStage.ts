/**
 * Leitura pura do palco Live (tela cheia com orbe): o que o orbe
 * mostra e quais controles aparecem por estado. Separado do
 * componente para testar sem DOM.
 */
import type { FreeLivePhase } from "./freeLive";
import type { LiveMode } from "./liveStatus";
import type { LiveSessionStatus } from "./liveStore";

export type OrbMood = "conectando" | "ouvindo" | "pensando" | "falando" | "mutado" | "erro";

export function orbMood(input: {
  status: LiveSessionStatus;
  mode: LiveMode | null;
  phase: FreeLivePhase | null;
  muted: boolean;
}): OrbMood {
  if (input.status === "error") return "erro";
  if (input.status === "connecting") return "conectando";
  if (input.muted) return "mutado";
  if (input.mode === "free") {
    if (input.phase === "pensando") return "pensando";
    if (input.phase === "falando") return "falando";
    return "ouvindo";
  }
  return "ouvindo";
}

export function orbMoodLabel(mood: OrbMood, mode: LiveMode | null): string {
  switch (mood) {
    case "conectando":
      return "Conectando…";
    case "mutado":
      return "Microfone mutado — toque em Desmutar para voltar";
    case "pensando":
      return "Pensando…";
    case "falando":
      return "Falando… toque em Interromper para cortar";
    case "erro":
      return "Algo falhou na conversa por voz";
    default:
      return mode === "free" ? "Ouvindo… pode falar" : "Ouvindo em tempo real… pode falar";
  }
}

export type LiveStageControls = {
  showInterrupt: boolean;
  showMute: boolean;
  showEnd: boolean;
};

/** Interromper só existe no modo grátis fora da escuta; mutar e encerrar, sempre em sessão. */
export function liveStageControls(input: {
  status: LiveSessionStatus;
  mode: LiveMode | null;
  phase: FreeLivePhase | null;
}): LiveStageControls {
  const inSession = input.status === "live" || input.status === "connecting";
  return {
    showInterrupt:
      input.status === "live" && input.mode === "free" && input.phase !== "ouvindo",
    showMute: input.status === "live",
    showEnd: inSession,
  };
}

/** O palco só ocupa a tela em sessão (ou erro dela); fora disso, nada. */
export function shouldShowLiveStage(status: LiveSessionStatus): boolean {
  return status === "live" || status === "connecting" || status === "error";
}
