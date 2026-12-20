/**
 * Stop do compositor: abortar o fetch durante a leitura do SSE pode
 * rejeitar como AbortError OU como TypeError "network error"
 * (bateria 2026-12-19: retomada após stop exibiu "network error" cru
 * sem resposta). Com o sinal abortado, qualquer rejeição de rede do
 * turno é cancelamento nomeado — nunca erro cru na tela. Pura.
 */
export function isStopAbort(err: unknown, signalAborted: boolean): boolean {
  if (err instanceof Error && err.name === "AbortError") return true;
  if (!signalAborted) return false;
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /network error|failed to fetch|load failed|aborted/i.test(message);
}

export const STOP_RESUME_MESSAGE =
  "Parei de acompanhar aqui. Se eu já estava executando, o passo atual pode concluir — me peça para continuar que eu retomo do checkpoint, sem repetir o pedido.";
