/**
 * Fila do compositor durante a execução (padrão Kimi) — decisão pura.
 *
 * Contrato: mensagem enviada com turno em andamento entra rotulada
 * "na fila", fica visível (todas, não só a primeira) e é processada
 * sozinha ao fim do turno — inclusive quando o turno termina em erro
 * ou cancelamento manual. Antes, cancelamento/"enviar agora"
 * encalhavam a fila (nunca processava) e o despacho pós-fila perdia o
 * contexto da mensagem, caindo em resposta genérica.
 */

export const COMPOSER_QUEUE_MAX = 3;

export type QueuedComposerMessage<TContext = unknown> = {
  id: string;
  text: string;
  artifacts?: unknown[];
  context?: TContext;
};

export function enqueueComposerMessage<T extends QueuedComposerMessage>(
  queue: readonly T[],
  message: T
): { queue: T[]; accepted: boolean } {
  if (queue.length >= COMPOSER_QUEUE_MAX) return { queue: [...queue], accepted: false };
  return { queue: [...queue, message], accepted: true };
}

/** Rótulo visível de cada item da fila (posição + texto). */
export function queuedMessageLabel(
  message: Pick<QueuedComposerMessage, "text" | "artifacts">,
  index: number,
  total: number
): string {
  const body = message.text.trim() || (message.artifacts?.length ? "Anexo(s)" : "");
  const position = total > 1 ? `${index + 1}/${total} · ` : "";
  return `${position}na fila: ${body}`;
}

export type TurnEndReason = "completed" | "error" | "manual_cancel" | "send_now_abort";

/**
 * Próxima mensagem ao fim do turno. Só NÃO despacha quando outro
 * turno já foi disparado por cima ("enviar agora" abortou o atual e
 * o novo está rodando) — nesse caso a fila espera o fim dele, sem
 * despacho concorrente. Cancelamento manual do turno atual não
 * cancela a fila: descartar é ação própria, visível em cada item.
 */
export function nextQueuedAfterTurn<T extends QueuedComposerMessage>(
  queue: readonly T[],
  reason: TurnEndReason,
  opts: { anotherTurnRunning?: boolean } = {}
): { next: T | null; rest: T[] } {
  if (queue.length === 0) return { next: null, rest: [] };
  if (reason === "send_now_abort" && opts.anotherTurnRunning) {
    return { next: null, rest: [...queue] };
  }
  const [next, ...rest] = queue;
  return { next, rest };
}
