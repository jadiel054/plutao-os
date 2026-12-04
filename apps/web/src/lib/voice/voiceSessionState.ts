/**
 * Máquina de estados da sessão de voz da Nix — pura, sem DOM.
 *
 * Usada pela orbe flutuante para refletir o ciclo real da sessão:
 * idle → connecting → listening ⇄ thinking/speaking → error/idle.
 *
 * Garantia fail-closed: transição não prevista NÃO altera o estado — um
 * evento perdido ou fora de ordem nunca deixa a UI num estado impossível
 * (ex.: "speaking" sem sessão conectada).
 */

export type VoiceSessionState =
  | "idle"
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "error";

export type VoiceSessionEvent =
  | { type: "start" }
  | { type: "connected" }
  | { type: "user-speech" }
  | { type: "assistant-speech" }
  | { type: "assistant-finished" }
  | { type: "interrupted" }
  | { type: "error" }
  | { type: "stop" };

const TRANSITIONS: Record<
  VoiceSessionState,
  Partial<Record<VoiceSessionEvent["type"], VoiceSessionState>>
> = {
  idle: { start: "connecting" },
  connecting: {
    connected: "listening",
    error: "error",
    stop: "idle",
  },
  listening: {
    "user-speech": "thinking",
    "assistant-speech": "speaking",
    error: "error",
    stop: "idle",
  },
  thinking: {
    "assistant-speech": "speaking",
    "assistant-finished": "listening",
    interrupted: "listening",
    "user-speech": "thinking",
    error: "error",
    stop: "idle",
  },
  // Barge-in: fala do usuário durante a resposta interrompe e volta a escutar.
  speaking: {
    "user-speech": "listening",
    interrupted: "listening",
    "assistant-finished": "listening",
    error: "error",
    stop: "idle",
  },
  error: {
    start: "connecting",
    stop: "idle",
  },
};

export type VoiceSessionMachine = {
  getState(): VoiceSessionState;
  dispatch(event: VoiceSessionEvent): VoiceSessionState;
  /** Sessão de voz está de fato ativa (não-idle, não-erro). */
  isActive(): boolean;
  reset(): void;
};

export function createVoiceSessionMachine(
  initial: VoiceSessionState = "idle"
): VoiceSessionMachine {
  let state: VoiceSessionState = initial;
  return {
    getState: () => state,
    dispatch(event: VoiceSessionEvent) {
      const next = TRANSITIONS[state][event.type];
      if (!next) return state;
      state = next;
      return state;
    },
    isActive: () => state !== "idle" && state !== "error",
    reset: () => {
      state = "idle";
    },
  };
}
