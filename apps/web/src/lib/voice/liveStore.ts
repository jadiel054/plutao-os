/**
 * Store compartilhado do estado da sessão Live.
 *
 * Antes, orbe e controle se falavam só por eventos do window — quem
 * montava depois (ex.: botão no compositor) não sabia se o Live já
 * estava ativo. Este store guarda o estado real publicado por quem
 * executa a sessão (NixLiveControl embedded) e qualquer componente lê
 * o valor corrente ao montar e assina mudanças.
 *
 * No modo grátis por turnos, publica também a fase (ouvindo/pensando/
 * falando), qual ouvido está em uso e as transcrições parciais — a UI
 * mostra isso em vez de fingir tempo real.
 */
import type { FreeLiveEar, FreeLivePhase } from "./freeLive";
import type { LiveMode } from "./liveStatus";

export type LiveSessionStatus = "idle" | "connecting" | "live" | "error";

export type LiveStoreState = {
  status: LiveSessionStatus;
  screenSharing: boolean;
  error: string | null;
  /** Modo da sessão corrente; null fora de sessão. */
  mode: LiveMode | null;
  /** Fase do modo grátis; null no realtime ou fora de sessão. */
  phase: FreeLivePhase | null;
  /** Ouvido em uso no modo grátis. */
  ear: FreeLiveEar | null;
  /** Transcrição parcial do turno corrente (modo grátis). */
  partial: string;
  /** Última fala do usuário já fechada (modo grátis). */
  lastUserText: string;
  /** Última resposta da Nix, mesmo se a voz do aparelho falhar. */
  lastReply: string;
  /** Aviso quando a voz de saída é a do aparelho sem pt-BR. */
  voiceNote: string | null;
  /** Microfone mutado pelo usuário no palco Live. */
  muted: boolean;
  /** Tempos medidos do último turno neste aparelho; null sem medição. */
  latencyNote: string | null;
};

const initial: LiveStoreState = {
  status: "idle",
  screenSharing: false,
  error: null,
  mode: null,
  phase: null,
  ear: null,
  partial: "",
  lastUserText: "",
  lastReply: "",
  voiceNote: null,
  muted: false,
  latencyNote: null,
};

let state: LiveStoreState = initial;
const listeners = new Set<(s: LiveStoreState) => void>();

export function getLiveState(): LiveStoreState {
  return state;
}

export function setLiveState(patch: Partial<LiveStoreState>): void {
  const next = { ...state, ...patch };
  if (
    next.status === state.status &&
    next.screenSharing === state.screenSharing &&
    next.error === state.error &&
    next.mode === state.mode &&
    next.phase === state.phase &&
    next.ear === state.ear &&
    next.partial === state.partial &&
    next.lastUserText === state.lastUserText &&
    next.lastReply === state.lastReply &&
    next.voiceNote === state.voiceNote &&
    next.muted === state.muted &&
    next.latencyNote === state.latencyNote
  ) {
    return;
  }
  state = next;
  for (const listener of listeners) listener(state);
}

export function subscribeLiveState(listener: (s: LiveStoreState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Só para testes. */
export function resetLiveState(): void {
  state = initial;
  listeners.clear();
}
