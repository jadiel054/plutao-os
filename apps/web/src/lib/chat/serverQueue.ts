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
 *                                 -> {stopped,runId?,status?,objective?,
 *                                     message?,messageId?} (mensagem de
 *                                     parada gravada no histórico)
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

export const QUEUE_TAB_FALLBACK_LABEL = "guardada só neste aparelho — pode sumir se recarregar";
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
  | {
      kind: "stopped";
      status: string | null;
      gateCancelledKind?: string | null;
      /** Tarefa parada nomeada (aditivo do servidor). */
      objective?: string | null;
      runId?: string | null;
      /** TODOS os runs parados (conversa + bot): latch da tela cobre todos. */
      runIds?: string[];
      /** Texto gravado no histórico pelo servidor (sobrevive a reload). */
      message?: string | null;
      /** Id da linha gravada — cliente exibe sem duplicar. */
      messageId?: string | null;
      messagePersisted?: boolean;
    }
  | {
      kind: "not_stopped";
      status: string | null;
      objective?: string | null;
      runId?: string | null;
      runIds?: string[];
      message?: string | null;
      messageId?: string | null;
      messagePersisted?: boolean;
    }
  | { kind: "failed"; error: string };

export async function postChatStop(input: {
  conversationId: string;
  botId?: string | null;
  /** Havia turno em execução na tela: stop vira lápide se o run ainda não nasceu. */
  executionInFlight?: boolean;
  /**
   * Objetivo que a tela lia ao parar (run da tela): só nomeia o aviso
   * gravado quando os runs parados não têm objetivo real (lápide/
   * genérico) — objetivo real do servidor sempre vence o hint.
   */
  objectiveHint?: string | null;
}): Promise<StopOutcome> {
  const objectiveHint = input.objectiveHint?.trim()
    ? input.objectiveHint.trim().slice(0, 200)
    : null;
  const result = await queueFetch(
    "/api/chat/stop",
    {
      method: "POST",
      body: JSON.stringify({
        conversationId: input.conversationId,
        ...(input.botId ? { botId: input.botId } : {}),
        ...(input.executionInFlight ? { executionInFlight: true } : {}),
        ...(objectiveHint ? { objectiveHint } : {}),
      }),
    },
    (data) => {
      const record = asRecord(data);
      if (!record || typeof record.stopped !== "boolean") return null;
      const text = (value: unknown) =>
        typeof value === "string" && value.trim() ? value : null;
      return {
        stopped: record.stopped,
        status: typeof record.status === "string" ? record.status : null,
        gateCancelledKind:
          typeof record.gateCancelledKind === "string"
            ? record.gateCancelledKind
            : null,
        objective: text(record.objective),
        runId: text(record.runId),
        runIds: Array.isArray(record.runIds)
          ? record.runIds.filter(
              (id): id is string => typeof id === "string" && Boolean(id.trim())
            )
          : [],
        // stopped: message é o aviso gravado; not_stopped: message é
        // o motivo e o aviso gravado (retry) vem em stopMessage.
        message: text(record.stopMessage) ?? (record.stopped ? text(record.message) : null),
        messageId: text(record.messageId),
        messagePersisted:
          typeof record.messagePersisted === "boolean"
            ? record.messagePersisted
            : undefined,
      };
    }
  );
  if (!result.ok) return { kind: "failed", error: result.error };
  const shared = {
    objective: result.value.objective,
    runId: result.value.runId,
    // Servidor antigo sem runIds: o runId único ainda alimenta o latch.
    runIds:
      result.value.runIds.length > 0
        ? result.value.runIds
        : result.value.runId
          ? [result.value.runId]
          : [],
    message: result.value.message,
    messageId: result.value.messageId,
    messagePersisted: result.value.messagePersisted,
  };
  return result.value.stopped
    ? {
        kind: "stopped",
        status: result.value.status,
        gateCancelledKind: result.value.gateCancelledKind,
        ...shared,
      }
    : { kind: "not_stopped", status: result.value.status, ...shared };
}

const GATE_CANCELLED_LABEL: Record<string, string> = {
  login_password: "a espera de login",
  login_code: "a espera do código de login",
  manual_login: "a espera de login manual",
  challenge: "a espera da verificação no navegador",
  approval: "a espera de aprovação",
};

/** Nota da fila segurada pelo stop (transitória: não vai ao histórico). */
export function queueHeldNote(queuedHeld?: number): string {
  return queuedHeld && queuedHeld > 0
    ? `${queuedHeld} mensagem(ns) continuam na fila e não saem sozinhas — use Enviar agora ou Descartar.`
    : "";
}

function cleanObjective(objective: string | null | undefined): string | null {
  const clean = (objective ?? "")
    .replace(/\s+/g, " ")
    .replace(/[«»]/g, "")
    .trim();
  if (!clean) return null;
  return clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
}

/**
 * Aviso nomeado do stop: QUAL tarefa parou («objective» do servidor,
 * com fallback do objetivo que a tela já lia), se uma espera
 * pendente foi cancelada junto e se a fila ficou segurada — nunca
 * genérico. Texto gravado pelo servidor (outcome.message) manda:
 * é o mesmo que volta no reload, sem divergir do aviso da hora.
 */
export function stopOutcomeMessage(
  outcome: StopOutcome,
  opts: { queuedHeld?: number; objective?: string | null } = {}
): string {
  const note = queueHeldNote(opts.queuedHeld);
  const queueNote = note ? ` ${note}` : "";
  if (outcome.kind === "stopped") {
    if (outcome.message?.trim()) return `${outcome.message.trim()}${queueNote}`;
    const gateLabel = outcome.gateCancelledKind
      ? (GATE_CANCELLED_LABEL[outcome.gateCancelledKind] ?? "a espera pendente")
      : null;
    const objective = cleanObjective(outcome.objective ?? opts.objective);
    const head = objective
      ? `Parei a tarefa «${objective}»${gateLabel ? ` e cancelei ${gateLabel}` : ""}.`
      : `Parei a execução no servidor${gateLabel ? ` e cancelei ${gateLabel}` : ""}.`;
    return (
      `${head} ` +
      `Nenhum passo novo roda depois do seu pedido; me peça para continuar que eu retomo a tarefa, sem repetir o pedido.${queueNote}`
    );
  }
  if (outcome.kind === "not_stopped") {
    // Retry do stop: servidor devolve a mensagem já gravada — é ela
    // que a tela mostra (sem duplicar), não um "nada em execução".
    if (outcome.message?.trim()) return `${outcome.message.trim()}${queueNote}`;
    return `Interrompi aqui e o servidor confirmou que não havia execução ativa para parar — nenhum passo novo roda a partir daqui; me peça para continuar que eu retomo.${queueNote}`;
  }
  return `Interrompi aqui, mas não consegui confirmar a parada no servidor — um passo que já estava rodando pode concluir; me peça para continuar que eu retomo.${queueNote}`;
}

/**
 * Linha do histórico a exibir na hora do stop: id da linha gravada
 * (reload traz o mesmo id — dedupe exato) e texto do servidor.
 * Null = nada gravado para exibir (aviso transitório é do chamador).
 */
export function stopMessageToAppend(
  outcome: StopOutcome
): { id: string; content: string } | null {
  if (outcome.kind === "failed") return null;
  const content = outcome.message?.trim();
  if (!content) return null;
  const id = outcome.messageId ?? (outcome.runId ? `stop-${outcome.runId}` : null);
  return id ? { id, content } : null;
}

/**
 * Uma verdade só de "executando" para o compositor: turno local
 * (ref síncrono/controller) OU run do servidor em "running" (outra
 * aba, reload, job continuando). Esperando login/aprovação
 * (waiting_user/takeover) NÃO enfileira: a mensagem é pedido novo/
 * continuação e despacha na hora, como antes.
 */
export function isTurnExecuting(input: {
  localSending: boolean;
  hasActiveController: boolean;
  serverRunStatus?: string | null;
  /**
   * Execução efetiva da presença derivada (presence.executing):
   * quando presente, manda sobre o status cru — run "running"
   * fantasma pós-cancelamento não enfileira nem segura a fila.
   */
  serverExecuting?: boolean;
}): boolean {
  return (
    input.localSending ||
    input.hasActiveController ||
    (input.serverExecuting ?? input.serverRunStatus === "running")
  );
}

const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "stopped",
  "superseded",
]);

/**
 * Despacho da fila ao fim da execução do servidor: SÓ na transição
 * running→terminal/ausente. running→waiting_user é espera de login
 * (a tarefa continua viva no card) — despachar ali atropelava a
 * espera; leitura inicial ausente também não é fim de turno.
 */
export function shouldDispatchQueuedOnRunTransition(
  previousStatus: string | null | undefined,
  nextStatus: string | null | undefined
): boolean {
  if (previousStatus !== "running") return false;
  return nextStatus == null || TERMINAL_RUN_STATUSES.has(nextStatus);
}

/**
 * Guard do despacho: exige leitura CONHECIDA do run (pendingGateLoaded)
 * quando há conversa — sem ler, "sem run" pode ser só poll que ainda
 * não voltou e o despacho correria em paralelo com a execução.
 * Sem conversa (convidado/primeiro turno) a fila de aba despacha.
 */
export function canDispatchQueuedNow(input: {
  runReadingKnown: boolean;
  hasConversation: boolean;
  executing: boolean;
  held: boolean;
}): boolean {
  if (input.held || input.executing) return false;
  if (input.hasConversation && !input.runReadingKnown) return false;
  return true;
}

/**
 * Pré-grava a mensagem do usuário ANTES da execução (enqueue+claim =
 * linha delivered no histórico). Sem isto, o par só era gravado no
 * fim do turno e abort/stop/steer apagavam a tarefa do histórico.
 * Falha devolve false nomeado pelo chamador; o envio segue.
 */
export async function prePersistUserMessage(input: {
  conversationId: string;
  text: string;
  clientId: string;
}): Promise<boolean> {
  if (!input.text.trim()) return false;
  const enqueued = await postServerQueueItem({
    conversationId: input.conversationId,
    text: input.text,
    mode: "queue",
    clientId: input.clientId,
  });
  if (!enqueued.ok) return false;
  const claim = await claimServerQueueItem({
    conversationId: input.conversationId,
    itemId: enqueued.value.item.id,
  });
  return claim.kind === "claimed";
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
