/**
 * Store compartilhado do estado da sessão Live.
 *
 * Antes, orbe e controle se falavam só por eventos do window — quem
 * montava depois (ex.: botão no compositor) não sabia se o Live já
 * estava ativo. Este store guarda o estado real publicado por quem
 * executa a sessão (NixLiveControl embedded) e qualquer componente lê
 * o valor corrente ao montar e assina mudanças.
 */
export type LiveSessionStatus = "idle" | "connecting" | "live" | "error";

export type LiveStoreState = {
  status: LiveSessionStatus;
  screenSharing: boolean;
  error: string | null;
};

const initial: LiveStoreState = { status: "idle", screenSharing: false, error: null };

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
    next.error === state.error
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
