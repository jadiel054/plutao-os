/**
 * Fila do compositor no SERVIDOR (Fatia E) — cliente + decisões puras.
 *
 * Contrato (núcleo servidor, em implementação paralela):
 *   POST   /api/chat/queue        {conversationId,text,mode,clientId}
 *                                 -> {item:{id,text,mode},runId}
 *   GET    /api/chat/queue?conversationId
 *                                 -> {items:[{id,text,mode,createdAt}]}
 *   POST   /api/chat/queue/claim  {conversationId,itemId}
 *                                 -> {claimed,item}
 *   DELETE /api/chat/queue        {conversationId,itemId}
 *   POST   /api/chat/stop         {conversationId,botId?}
 *                                 -> {stopped,runId?,status?}
 *
 * Regras do cliente:
 * - Enfileirar grava no servidor; sessionStorage é SÓ fallback nomeado
 *   quando o servidor não confirma (item marcado "tab").
 * - Despacho faz claim ANTES de enviar: claim recusado (outra aba/
 *   aparelho assumiu) ou claim sem resposta = NÃO despacha duplicado.
 * - "Enviar agora" é steer: POST mode:"steer" com o MESMO clientId
 *   (idempotência/atualização do item), claim, aborta o turno atual e
 *   despacha — sem fechar gate pendente.
 * - O texto já chega aqui redigido (redactSecrets no compositor).
 */

export type QueueMode = "queue" | "steer";

/** Onde o item está gravado de verdade: servidor ou só nesta aba. */
export type QueuePersistence = "server" | "tab";

export type ServerQueuedItem = {
  id: string;
  text: string;
  mode: QueueMode;
  createdAt?: string | null;
  /** Eco do clientId, se o servidor devolver (dedupe pós-reload). */
  clientId?: string | null;
};

export const QUEUE_TAB_FALLBACK_LABEL = "só nesta aba — servidor não confirmou a fila";
export const QUEUE_TAB_FALLBACK_TOAST =
  "Não consegui gravar a mensagem na fila do servidor — ela ficou só nesta aba e sai ao fim do turno; se recarregar, ela pode se perder.";
export const QUEUE_CLAIM_TAKEN_MESSAGE =
  "Uma mensagem da fila já foi assumida em outra aba ou aparelho — não vou enviar duplicada.";
export const QUEUE_CLAIM_FAILED_MESSAGE =
  "Não consegui confirmar a mensagem da fila no servidor — ela continua na fila para não enviar duplicada; tente de novo ao fim do próximo turno ou recarregue a conversa.";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

export function parseServerQueuedItem(value: unknown): ServerQueuedItem | null {
  const item = asRecord(value);
  if (!item) return null;
  const id = typeof item.id === "string" ? item.id : "";
  const text = typeof item.text === "string" ? item.text : "";
  if (!id || !text.trim()) return null;
  return {
    id,
    text,
    mode: item.mode === "steer" ? "steer" : "queue",
    createdAt: typeof item.createdAt === "string" ? item.createdAt : null,
    clientId: typeof item.clientId === "string" ? item.clientId : null,
  };
}

/** GET /api/chat/queue -> itens válidos, na ordem do servidor. */
export function parseServerQueueItems(data: unknown): ServerQueuedItem[] {
  const record = asRecord(data);
  const items = Array.isArray(record?.items) ? record.items : [];
  return items
    .map(parseServerQueuedItem)
    .filter((item): item is ServerQueuedItem => item !== null);
}

export type QueueClientResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

async function queueFetch<T>(
  input: string,
  init: RequestInit,
  parse: (data: unknown) => T | null
): Promise<QueueClientResult<T>> {
  try {
    const res = await fetch(input, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const record = asRecord(data);
      const error =
        typeof record?.error === "string" && record.error.trim()
          ? record.error
          : `fila do servidor respondeu ${res.status}`;
      return { ok: false, error };
    }
    const value = parse(data);
    if (value === null) return { ok: false, error: "resposta da fila sem item válido" };
    return { ok: true, value };
  } catch {
    return { ok: false, error: "sem conexão com a fila do servidor" };
  }
}

export function postServerQueueItem(input: {
  conversationId: string;
  text: string;
  mode: QueueMode;
  clientId: string;
}): Promise<QueueClientResult<{ item: ServerQueuedItem; runId: string | null }>> {
  return queueFetch(
    "/api/chat/queue",
    { method: "POST", body: JSON.stringify(input) },
    (data) => {
      const record = asRecord(data);
      const item = parseServerQueuedItem(record?.item);
      if (!item) return null;
      return {
        item,
        runId: typeof record?.runId === "string" ? record.runId : null,
      };
    }
  );
}

export function fetchServerQueue(
  conversationId: string
): Promise<QueueClientResult<ServerQueuedItem[]>> {
  return queueFetch(
    `/api/chat/queue?conversationId=${encodeURIComponent(conversationId)}`,
    { method: "GET", cache: "no-store" },
    (data) => parseServerQueueItems(data)
  );
}

export type ClaimOutcome =
  | { kind: "claimed"; item: ServerQueuedItem | null }
  | { kind: "taken" }
  | { kind: "failed"; error: string };

/**
 * Claim antes do despacho. Só "claimed" autoriza enviar; "taken"
 * (claimed:false) e "failed" (rede/HTTP) seguram o despacho para
 * nunca duplicar o pedido.
 */
export async function claimServerQueueItem(input: {
  conversationId: string;
  itemId: string;
}): Promise<ClaimOutcome> {
  const result = await queueFetch(
    "/api/chat/queue/claim",
    { method: "POST", body: JSON.stringify(input) },
    (data) => {
      const record = asRecord(data);
      if (!record || typeof record.claimed !== "boolean") return null;
      return {
        claimed: record.claimed,
        item: parseServerQueuedItem(record.item),
      };
    }
  );
  if (!result.ok) return { kind: "failed", error: result.error };
  if (!result.value.claimed) return { kind: "taken" };
  return { kind: "claimed", item: result.value.item };
}

export function deleteServerQueueItem(input: {
  conversationId: string;
  itemId: string;
}): Promise<QueueClientResult<true>> {
  return queueFetch(
    "/api/chat/queue",
    { method: "DELETE", body: JSON.stringify(input) },
    () => true
  );
}

export type StopOutcome =
  | { kind: "stopped"; status: string | null }
  | { kind: "not_stopped"; status: string | null }
  | { kind: "failed"; error: string };

export async function postChatStop(input: {
  conversationId: string;
  botId?: string | null;
}): Promise<StopOutcome> {
  const result = await queueFetch(
    "/api/chat/stop",
    {
      method: "POST",
      body: JSON.stringify({
        conversationId: input.conversationId,
        ...(input.botId ? { botId: input.botId } : {}),
      }),
    },
    (data) => {
      const record = asRecord(data);
      if (!record || typeof record.stopped !== "boolean") return null;
      return {
        stopped: record.stopped,
        status: typeof record.status === "string" ? record.status : null,
      };
    }
  );
  if (!result.ok) return { kind: "failed", error: result.error };
  return result.value.stopped
    ? { kind: "stopped", status: result.value.status }
    : { kind: "not_stopped", status: result.value.status };
}

/** Toast/aviso nomeado do stop, conforme o que o servidor confirmou. */
export function stopOutcomeMessage(outcome: StopOutcome): string {
  if (outcome.kind === "stopped") {
    return "Parei a execução no servidor. Me peça para continuar que eu retomo a tarefa, sem repetir o pedido.";
  }
  if (outcome.kind === "not_stopped") {
    return "Interrompi aqui, mas o servidor não confirmou uma execução ativa para parar — se um passo já estava rodando, ele pode concluir; me peça para continuar que eu retomo.";
  }
  return "Interrompi aqui, mas não consegui confirmar a parada no servidor — se um passo já estava rodando, ele pode concluir; me peça para continuar que eu retomo.";
}

/**
 * Mescla itens do servidor na fila local sem duplicar: item local com
 * o mesmo serverId (ou clientId igual ao id do servidor) é o mesmo
 * pedido. Itens locais de outras conversas e fallback de aba ficam.
 */
export function mergeServerQueueItems<T extends { id: string; serverId?: string }>(
  local: readonly T[],
  serverItems: readonly ServerQueuedItem[],
  toLocal: (item: ServerQueuedItem) => T
): T[] {
  const known = new Set<string>();
  for (const item of local) {
    known.add(item.id);
    if (item.serverId) known.add(item.serverId);
  }
  const merged = [...local];
  for (const item of serverItems) {
    if (known.has(item.id) || (item.clientId && known.has(item.clientId))) continue;
    known.add(item.id);
    merged.push(toLocal(item));
  }
  return merged;
}
