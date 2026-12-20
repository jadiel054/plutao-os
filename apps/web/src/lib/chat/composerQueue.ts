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

/**
 * Captura a conversa de ORIGEM no item da fila: sem isto o despacho
 * pós-turno usava a conversa ativa no momento do despacho — trocar de
 * conversa durante a execução mandava a mensagem enfileirada para a
 * conversa errada (bateria 2026-12-20). Contexto explícito (quick-send
 * com destino próprio) vence a origem capturada.
 */
export function captureQueuedContext<TContext extends { conversationId?: string }>(
  context: TContext | undefined,
  originConversationId: string | null | undefined
): TContext | { conversationId: string } | undefined {
  if (context?.conversationId) return context;
  if (!originConversationId) return context;
  return { ...context, conversationId: originConversationId };
}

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

/**
 * Persistência da fila na aba (Fatia D; persistência no servidor é a
 * Fatia E): reload/interrupção de streaming não perde o pedido
 * enfileirado — ele volta rotulado e despacha quando não há turno.
 * Só texto + conversa de origem (anexos/contexto rico não persistem).
 */
export const COMPOSER_QUEUE_STORAGE_KEY = "plutao_composer_queue_v1";

export type PersistedQueuedMessage = {
  id: string;
  text: string;
  conversationId: string | null;
};

export function serializeComposerQueue(
  queue: readonly QueuedComposerMessage<{ conversationId?: string }>[]
): string {
  const items: PersistedQueuedMessage[] = queue
    .filter((item) => item.text.trim().length > 0)
    .slice(0, COMPOSER_QUEUE_MAX)
    .map((item) => ({
      id: item.id,
      text: item.text,
      conversationId: item.context?.conversationId ?? null,
    }));
  return JSON.stringify(items);
}

export function parsePersistedComposerQueue(
  raw: string | null | undefined
): PersistedQueuedMessage[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PersistedQueuedMessage =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as PersistedQueuedMessage).id === "string" &&
          typeof (item as PersistedQueuedMessage).text === "string" &&
          (item as PersistedQueuedMessage).text.trim().length > 0
      )
      .slice(0, COMPOSER_QUEUE_MAX)
      .map((item) => ({
        id: item.id,
        text: item.text,
        conversationId:
          typeof item.conversationId === "string" ? item.conversationId : null,
      }));
  } catch {
    return [];
  }
}
