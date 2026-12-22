/**
 * FILA DO COMPOSITOR NO SERVIDOR + STOP (Fatia E, núcleo servidor).
 *
 * O cliente vive em ./serverQueue.ts (fetch + decisões puras); este
 * módulo é SÓ servidor (banco + log da missão) e nunca pode ser
 * importado por componente — por isso arquivo separado.
 *
 * Sem migration: item enfileirado é uma linha em `messages`
 * (role=user, texto íntegro) com metadata
 * {queueState:"queued", queueMode:"queue"|"steer", clientId, queuedAt}.
 * O histórico (GET messages) filtra queueState=queued — item na fila
 * não é turno ainda. Claim NÃO apaga: vira queueState="delivered"
 * atomicamente e passa a ser a mensagem do usuário no histórico
 * (gravada ANTES da execução; abort/stop/steer não a apagam) e a
 * lápide de idempotência do clientId — repetir steer/enqueue depois
 * do claim devolve o entregue, nunca insere uma segunda linha com o
 * mesmo texto (duplicação do "Enviar agora", bateria pós-E). O par
 * user+assistant do fim do turno consome essa linha (paired) sem
 * duplicar o texto (persistChatMessages).
 *
 * Com missão ativa na conversa, enqueue/claim/stop também registram o
 * evento tipado no log do run (message_queued/message_delivered/
 * run_stopped, actor=user). "steer" (redirecionar/"enviar agora") e
 * stop sobem a época: escrita tardia do passo anterior cai no fencing
 * e é registrada como descartada, nunca aplicada. Gate pendente NÃO é
 * fechado por steer (a espera continua); stop cancela o gate na mesma
 * transação do evento terminal (garantia do runStore).
 *
 * "Enviar agora" de item já enfileirado: POST steer com o MESMO
 * clientId promove o item queue→steer e sobe a época uma vez (chave
 * de idempotência própria do upgrade); repetir devolve o existente.
 *
 * Sem missão ativa, enqueue só grava a linha: o claim posterior
 * despacha um turno genérico normal. Nada aqui executa a mensagem —
 * quem despacha é o cliente, pelo fluxo de chat existente.
 *
 * PR-2 (auditoria F6/F7): inserts da fila/stop serializam por
 * conversa com pg_advisory_xact_lock na mesma transação (cap e
 * clientId únicos sem índice); claim grava lease de 2 min e, antes
 * de list/claim, delivered expirado sem pareamento volta a queued
 * para redrenar (paired nunca); retry de enqueue de item queued
 * conserta o message_queued ausente com append idempotente.
 *
 * Erros nomeados em pt-BR, sem termo interno na mensagem. Payload de
 * evento nunca carrega o texto inteiro (só preview curto) nem segredo.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { agents, conversations, messages, type Db } from "@plutao/db";
import { getDb } from "@/lib/db";
import {
  appendRunEvent,
  createRun,
  getRunStore,
  RunTransitionError,
  StaleRunEpochError,
  type RunRecord,
  type RunStorePort,
} from "@/lib/runs/runStore";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";
import { isRunStale, reapStaleRun } from "@/lib/runs/runOwner";
import { stopOutcomeMessage } from "./serverQueue";

export const SERVER_QUEUE_MAX = 3;
export const SERVER_QUEUE_TEXT_MAX = 24_000;
/**
 * Lease do claim: quem reivindica tem esta janela para despachar e o
 * turno parear (delivered→paired). Claim expirado sem pareamento =
 * despacho não confirmado (aba caiu/resposta perdida): o item volta
 * para a fila e é redrenado, em vez de ficar delivered para sempre
 * sem nunca virar turno (F7).
 */
export const SERVER_QUEUE_CLAIM_LEASE_MS = 2 * 60_000;
const PREVIEW_MAX = 120;

export type ServerQueueMode = "queue" | "steer";

export interface ServerQueueItem {
  id: string;
  conversationId: string;
  text: string;
  mode: ServerQueueMode;
  clientId: string;
  queuedAt: string;
  /** Alias de queuedAt: é o campo que o cliente lê (serverQueue.ts). */
  createdAt: string;
}

/** Erro nomeado da fila/stop: código estável + mensagem pt-BR p/ tela. */
export class ServerQueueError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus: number
  ) {
    super(message);
    this.name = "ServerQueueError";
  }
}

function conversationNotFound(): ServerQueueError {
  // Mesmo erro para inexistente e de outro dono: não vaza existência.
  return new ServerQueueError(
    "conversa_nao_encontrada",
    "Conversa não encontrada.",
    404
  );
}

// ---------------------------------------------------------------------------
// Porta de mensagens (produção: Drizzle; testes: fake fiel em memória).
// ---------------------------------------------------------------------------

export interface QueuedMessageRow {
  id: string;
  conversationId: string;
  content: string;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

export interface ServerQueueMessagePort {
  getConversation(
    conversationId: string
  ): Promise<{ userId: string; botId: string | null } | null>;
  /** Dono do bot (fallback do stop); null se o bot não existe. */
  getBotOwner(botId: string): Promise<string | null>;
  listQueued(conversationId: string): Promise<QueuedMessageRow[]>;
  /**
   * Insert com teto e idempotência serializados por conversa: só
   * grava se houver menos de `cap` itens queued e nenhum
   * queued/delivered/paired com o mesmo clientId. Null = não gravou
   * (teto ou duplicado — quem chama relê para distinguir). A
   * instrução única NÃO basta sem índice único: em READ COMMITTED,
   * duas transações concorrentes não enxergam a linha não-commitada
   * uma da outra e ambas passariam no count/not-exists (F6) — por
   * isso a implementação Drizzle roda lock+insert na mesma
   * transação (pg_advisory_xact_lock por conversa).
   */
  insertQueuedIfAllowed(input: {
    id: string;
    conversationId: string;
    text: string;
    metadata: Record<string, unknown>;
    clientId: string;
    cap: number;
  }): Promise<QueuedMessageRow | null>;
  /**
   * DELETE atômico só de linha ainda queued (claim/discard): quem
   * apaga primeiro leva o item; o segundo recebe null. Linha que já
   * virou turno (sem queueState=queued) nunca é apagada aqui.
   */
  deleteQueued(
    conversationId: string,
    itemId: string
  ): Promise<QueuedMessageRow | null>;
  /**
   * Claim atômico queued→delivered (UPDATE só de linha ainda queued):
   * quem reivindica primeiro leva; o segundo recebe null. A linha
   * entregue fica como histórico + lápide do clientId. Grava o lease
   * (claimedAt/claimExpiresAt) no metadata: sem pareamento até
   * claimExpiresAt, o item volta para a fila (requeueExpiredClaims).
   */
  claimQueued(
    conversationId: string,
    itemId: string,
    claim?: { claimedAt: string; claimExpiresAt: string }
  ): Promise<QueuedMessageRow | null>;
  /**
   * Requeue atômico (UPDATE único): delivered com claim expirado e
   * sem pareamento volta a queued (lease removido) para redrenar.
   * Paired nunca volta (predicado é só delivered); claim válido
   * também não. Opcional na porta para fakes antigos continuarem
   * compatíveis — produção (Drizzle) sempre implementa.
   */
  requeueExpiredClaims?(
    conversationId: string,
    nowIso: string
  ): Promise<QueuedMessageRow[]>;
  /** Linha da fila/entregue pelo clientId (idempotência pós-claim). */
  findByClientId(
    conversationId: string,
    clientId: string
  ): Promise<QueuedMessageRow | null>;
  /** Promove queue→steer só se ainda queued; null se já saiu da fila. */
  promoteQueuedToSteer(
    conversationId: string,
    itemId: string
  ): Promise<QueuedMessageRow | null>;
  /**
   * Linha assistant do stop, idempotente por runId: se já existe
   * linha com metadata.stopRunId/stopRunIds cruzando `runIds` nesta
   * conversa, devolve ELA (retry não duplica o aviso no histórico);
   * senão grava e devolve a nova.
   */
  /** Última mensagem do usuário já entregue (nomeia stop sem run). */
  lastUserText?(conversationId: string): Promise<string | null>;
  insertStopMessageIfAbsent(input: {
    id: string;
    conversationId: string;
    content: string;
    metadata: Record<string, unknown>;
    runIds: string[];
  }): Promise<QueuedMessageRow>;
}

const queuedPredicate = sql`${messages.metadata}->>'queueState' = 'queued'`;

function toRow(row: {
  id: string;
  conversationId: string;
  content: string;
  metadata: unknown;
  createdAt: Date | null;
}): QueuedMessageRow {
  return {
    id: row.id,
    conversationId: row.conversationId,
    content: row.content,
    metadata:
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : null,
    createdAt: row.createdAt ?? new Date(0),
  };
}

const rowSelection = {
  id: messages.id,
  conversationId: messages.conversationId,
  content: messages.content,
  metadata: messages.metadata,
  createdAt: messages.createdAt,
};

type QueueQueryHost = Pick<Db, "insert" | "update" | "select" | "execute">;

export class DrizzleServerQueueMessages implements ServerQueueMessagePort {
  constructor(private readonly db: Db = getDb()) {}

  /**
   * Executa o conjunto atomicamente: batch transacional no Neon HTTP
   * (produção; db.transaction lança nesse driver) ou transação
   * interativa onde o driver suporta (pg/testes) — mesmo padrão do
   * runStore. É o que mantém o advisory lock vivo até o commit.
   */
  private async runAtomic(
    build: (host: QueueQueryHost) => Array<PromiseLike<unknown>>
  ): Promise<unknown[]> {
    const db = this.db as Db & {
      batch?: (queries: Array<PromiseLike<unknown>>) => Promise<unknown[]>;
    };
    const isNeonHttp =
      typeof db.batch === "function" &&
      (db as unknown as { session?: { constructor?: { name?: string } } })
        .session?.constructor?.name !== "NodePgSession";
    if (isNeonHttp && db.batch) {
      return db.batch(build(this.db));
    }
    return this.db.transaction(async (tx) => {
      const out: unknown[] = [];
      for (const query of build(tx as unknown as QueueQueryHost)) {
        out.push(await query);
      }
      return out;
    });
  }

  /**
   * Lock transacional por conversa (F6): serializa insertQueued/
   * insertStop concorrentes na mesma conversa sem índice único —
   * quem espera só avalia count/not-exists depois do commit do
   * outro, enxergando a linha dele. Solta sozinho no commit/rollback.
   */
  private conversationLock(host: QueueQueryHost, conversationId: string) {
    // execute (não select sem FROM): é a forma que o batch do
    // neon-http aceita (_prepare) e roda na mesma transação.
    return host.execute(
      sql`select pg_advisory_xact_lock(hashtext(${conversationId}))`
    );
  }

  async getConversation(conversationId: string) {
    const rows = await this.db
      .select({ userId: conversations.userId, botId: conversations.botId })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);
    return rows[0] ?? null;
  }

  async getBotOwner(botId: string) {
    const rows = await this.db
      .select({ userId: agents.userId })
      .from(agents)
      .where(eq(agents.id, botId))
      .limit(1);
    return rows[0]?.userId ?? null;
  }

  async listQueued(conversationId: string): Promise<QueuedMessageRow[]> {
    const rows = await this.db
      .select(rowSelection)
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), queuedPredicate))
      .orderBy(asc(messages.createdAt));
    return rows.map(toRow);
  }

  async insertQueuedIfAllowed(
    input: Parameters<ServerQueueMessagePort["insertQueuedIfAllowed"]>[0]
  ): Promise<QueuedMessageRow | null> {
    // Lock ANTES do insert-select, na mesma transação: concorrentes
    // da mesma conversa serializam e o segundo enxerga o commit do
    // primeiro no count/not-exists (cap e clientId únicos sem índice).
    const results = await this.runAtomic((host) => [
      this.conversationLock(host, input.conversationId),
      host
        .insert(messages)
        .select(
          host
            .select({
              id: sql`${input.id}::uuid`.as("id"),
              conversationId: sql`${input.conversationId}::uuid`.as("conversationId"),
              role: sql`'user'::text`.as("role"),
              content: sql`${input.text}::text`.as("content"),
              metadata: sql`${JSON.stringify(input.metadata)}::jsonb`.as("metadata"),
              createdAt: sql`now()`.as("createdAt"),
            })
            .from(conversations)
            .where(
              and(
                eq(conversations.id, input.conversationId),
                sql`(select count(*) from messages m where m.conversation_id = ${input.conversationId}::uuid and m.metadata->>'queueState' = 'queued') < ${input.cap}`,
                sql`not exists (select 1 from messages m where m.conversation_id = ${input.conversationId}::uuid and m.metadata->>'queueState' in ('queued','delivered','paired') and m.metadata->>'clientId' = ${input.clientId})`
              )
            )
        )
        .returning(rowSelection),
    ]);
    const rows = results[1] as Array<Parameters<typeof toRow>[0]>;
    return rows[0] ? toRow(rows[0]) : null;
  }

  async deleteQueued(
    conversationId: string,
    itemId: string
  ): Promise<QueuedMessageRow | null> {
    const rows = await this.db
      .delete(messages)
      .where(
        and(
          eq(messages.id, itemId),
          eq(messages.conversationId, conversationId),
          queuedPredicate
        )
      )
      .returning(rowSelection);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async claimQueued(
    conversationId: string,
    itemId: string,
    claim?: { claimedAt: string; claimExpiresAt: string }
  ): Promise<QueuedMessageRow | null> {
    const claimedAt = claim?.claimedAt ?? new Date().toISOString();
    const claimExpiresAt =
      claim?.claimExpiresAt ??
      new Date(Date.parse(claimedAt) + SERVER_QUEUE_CLAIM_LEASE_MS).toISOString();
    const rows = await this.db
      .update(messages)
      .set({
        metadata: sql`jsonb_set(jsonb_set(jsonb_set(jsonb_set(coalesce(${messages.metadata}, '{}'::jsonb), '{queueState}', '"delivered"'::jsonb), '{deliveredAt}', to_jsonb(${claimedAt}::text)), '{claimedAt}', to_jsonb(${claimedAt}::text)), '{claimExpiresAt}', to_jsonb(${claimExpiresAt}::text))`,
      })
      .where(
        and(
          eq(messages.id, itemId),
          eq(messages.conversationId, conversationId),
          queuedPredicate
        )
      )
      .returning(rowSelection);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async requeueExpiredClaims(
    conversationId: string,
    nowIso: string
  ): Promise<QueuedMessageRow[]> {
    // UPDATE único e atômico: só delivered (paired nunca), lease
    // presente e vencido. CASE protege o cast de claimExpiresAt
    // malformado (legado/manual) sem derrubar list/claim. Lease e
    // deliveredAt saem para o próximo claim gravar os seus.
    const rows = await this.db
      .update(messages)
      .set({
        metadata: sql`jsonb_set(jsonb_set(coalesce(${messages.metadata}, '{}'::jsonb) - 'claimedAt' - 'claimExpiresAt' - 'deliveredAt', '{queueState}', '"queued"'::jsonb), '{requeuedAt}', to_jsonb(${nowIso}::text))`,
      })
      .where(
        and(
          eq(messages.conversationId, conversationId),
          sql`${messages.metadata}->>'queueState' = 'delivered'`,
          sql`case when ${messages.metadata}->>'claimExpiresAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (${messages.metadata}->>'claimExpiresAt')::timestamptz <= ${nowIso}::timestamptz else false end`
        )
      )
      .returning(rowSelection);
    return rows.map(toRow);
  }

  async findByClientId(
    conversationId: string,
    clientId: string
  ): Promise<QueuedMessageRow | null> {
    const rows = await this.db
      .select(rowSelection)
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversationId),
          sql`${messages.metadata}->>'clientId' = ${clientId}`,
          sql`${messages.metadata}->>'queueState' in ('queued','delivered','paired')`
        )
      )
      .orderBy(asc(messages.createdAt))
      .limit(1);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async promoteQueuedToSteer(
    conversationId: string,
    itemId: string
  ): Promise<QueuedMessageRow | null> {
    const rows = await this.db
      .update(messages)
      .set({
        metadata: sql`jsonb_set(coalesce(${messages.metadata}, '{}'::jsonb), '{queueMode}', '"steer"'::jsonb)`,
      })
      .where(
        and(
          eq(messages.id, itemId),
          eq(messages.conversationId, conversationId),
          queuedPredicate
        )
      )
      .returning(rowSelection);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async lastUserText(conversationId: string): Promise<string | null> {
    const rows = await this.db
      .select({ content: messages.content })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conversationId),
          eq(messages.role, "user"),
          sql`coalesce(${messages.metadata}->>'queueState','') <> 'queued'`
        )
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);
    return rows[0]?.content ?? null;
  }

  async insertStopMessageIfAbsent(
    input: Parameters<ServerQueueMessagePort["insertStopMessageIfAbsent"]>[0]
  ): Promise<QueuedMessageRow> {
    // Predicado de idempotência por runId (primário ou qualquer um
    // dos runs parados na mesma operação).
    const matchFor = (metadata: ReturnType<typeof sql>) =>
      sql.join(
        input.runIds.map(
          (runId) =>
            sql`(${metadata}->>'stopRunId' = ${runId} or coalesce(${metadata}->'stopRunIds', '[]'::jsonb) @> jsonb_build_array(${runId}::text))`
        ),
        sql` or `
      );
    const findExisting = async (): Promise<QueuedMessageRow | null> => {
      const rows = await this.db
        .select(rowSelection)
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, input.conversationId),
            sql`(${matchFor(sql`${messages.metadata}`)})`
          )
        )
        .orderBy(asc(messages.createdAt))
        .limit(1);
      return rows[0] ? toRow(rows[0]) : null;
    };
    const existing = await findExisting();
    if (existing) return existing;
    // Mesmo lock por conversa do insert da fila (F6): stops
    // concorrentes serializam e o segundo enxerga o aviso commitado
    // do primeiro no not-exists — sem linha duplicada e sem índice.
    const results = await this.runAtomic((host) => [
      this.conversationLock(host, input.conversationId),
      host
        .insert(messages)
        .select(
          host
            .select({
              id: sql`${input.id}::uuid`.as("id"),
              conversationId: sql`${input.conversationId}::uuid`.as("conversationId"),
              role: sql`'assistant'::text`.as("role"),
              content: sql`${input.content}::text`.as("content"),
              metadata: sql`${JSON.stringify(input.metadata)}::jsonb`.as("metadata"),
              createdAt: sql`now()`.as("createdAt"),
            })
            .from(conversations)
            .where(
              and(
                eq(conversations.id, input.conversationId),
                sql`not exists (select 1 from messages m where m.conversation_id = ${input.conversationId}::uuid and (${matchFor(sql`m.metadata`)}))`
              )
            )
        )
        .returning(rowSelection),
    ]);
    const rows = results[1] as Array<Parameters<typeof toRow>[0]>;
    if (rows[0]) return toRow(rows[0]);
    // Corrida: outra requisição gravou primeiro — devolve a dela.
    const raced = await findExisting();
    if (raced) return raced;
    throw new ServerQueueError(
      "stop_sem_registro",
      "Parei a execução, mas não consegui gravar o aviso na conversa.",
      500
    );
  }
}

let defaultMessages: ServerQueueMessagePort | null = null;
function getMessages(): ServerQueueMessagePort {
  if (!defaultMessages) defaultMessages = new DrizzleServerQueueMessages();
  return defaultMessages;
}

/** Injeção para testes (fake fiel); null volta ao Drizzle. */
export function setServerQueueMessagesForTests(
  port: ServerQueueMessagePort | null
): void {
  defaultMessages = port;
}

// ---------------------------------------------------------------------------
// Conversões e predicados puros.
// ---------------------------------------------------------------------------

function rowToItem(row: QueuedMessageRow): ServerQueueItem {
  const meta = row.metadata ?? {};
  const queuedAt =
    typeof meta.queuedAt === "string"
      ? meta.queuedAt
      : row.createdAt.toISOString();
  return {
    id: row.id,
    conversationId: row.conversationId,
    text: row.content,
    mode: meta.queueMode === "steer" ? "steer" : "queue",
    clientId: typeof meta.clientId === "string" ? meta.clientId : "",
    queuedAt,
    createdAt: queuedAt,
  };
}

/** Linha ainda na fila? (histórico GET filtra estas — não são turno). */
export function isQueuedMessageMetadata(metadata: unknown): boolean {
  return (
    typeof metadata === "object" &&
    metadata !== null &&
    (metadata as Record<string, unknown>).queueState === "queued"
  );
}

export function filterQueuedFromHistory<T extends { metadata?: unknown }>(
  rows: readonly T[]
): T[] {
  return rows.filter((row) => !isQueuedMessageMetadata(row.metadata));
}

function previewOf(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > PREVIEW_MAX
    ? `${oneLine.slice(0, PREVIEW_MAX)}…`
    : oneLine;
}

async function requireOwnedConversation(
  port: ServerQueueMessagePort,
  userId: string,
  conversationId: string
): Promise<{ userId: string; botId: string | null }> {
  const conversation = await port.getConversation(conversationId);
  if (!conversation || conversation.userId !== userId) {
    throw conversationNotFound();
  }
  return conversation;
}

/**
 * Append de evento do usuário com época fresca: corrida com escrita do
 * loop (época/status mudaram) relê a missão ativa e tenta de novo;
 * missão que terminou no meio devolve null (nada a registrar — o item
 * da fila continua válido para o próximo turno). Erro de escrita que
 * não é corrida LANÇA (falha fechada).
 */
async function appendUserEventWithFreshEpoch(
  store: RunStorePort,
  conversationId: string,
  build: (run: RunRecord) => Parameters<typeof appendRunEvent>[1]
): Promise<RunRecord | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const run = await store.findActiveRunForConversation(conversationId);
    if (!run) return null;
    try {
      const { run: updated } = await appendRunEvent(store, build(run));
      return updated;
    } catch (err) {
      if (err instanceof StaleRunEpochError || err instanceof RunTransitionError) {
        continue; // relê estado fresco: outra época ou missão terminal
      }
      throw err;
    }
  }
  // Contenção persistente: nomeado, nunca silêncio fingindo registro.
  throw new ServerQueueError(
    "estado_ocupado",
    "Não consegui registrar isso agora porque a execução está mudando de estado — tente de novo em instantes.",
    409
  );
}

/**
 * Conserta o registro de item AINDA queued no retry do enqueue: a
 * linha pode ter gravado e o append do message_queued falhado (ou
 * não havia missão ativa na primeira vez). Se o evento já existe —
 * chave base ou a do upgrade steer — não registra de novo nem sobe
 * época outra vez; se falta, append idempotente pela chave base
 * (steer sobe a época uma única vez, no commit que gravar). Sem
 * missão ativa devolve null: nada a registrar ainda.
 */
async function ensureQueuedEventRecorded(
  store: RunStorePort,
  conversationId: string,
  item: ServerQueueItem
): Promise<RunRecord | null> {
  const active = await store.findActiveRunForConversation(conversationId);
  if (!active) return null;
  if (item.clientId) {
    const [base, upgrade] = await Promise.all([
      store.getEventByIdempotencyKey(active.id, item.clientId),
      store.getEventByIdempotencyKey(active.id, `${item.clientId}:steer`),
    ]);
    if (base || upgrade) return active;
  }
  return appendUserEventWithFreshEpoch(store, conversationId, (run) => ({
    runId: run.id,
    epoch: run.epoch,
    type: "message_queued",
    actor: "user",
    idempotencyKey: item.clientId || null,
    advanceEpoch: item.mode === "steer",
    payload: { messageId: item.id, mode: item.mode, preview: previewOf(item.text) },
  }));
}

/**
 * Antes de list/claim: delivered com lease vencido e sem pareamento
 * volta para a fila (despacho não confirmado é redrenado, nunca
 * perdido). Falha aqui LANÇA — listar/reivindicar por cima de um
 * estado não-consertado arriscaria despacho duplicado.
 */
async function requeueExpiredClaims(
  port: ServerQueueMessagePort,
  conversationId: string
): Promise<void> {
  if (!port.requeueExpiredClaims) return;
  await port.requeueExpiredClaims(conversationId, new Date().toISOString());
}

/**
 * Reaper na leitura da fila (PR-2): run `running` órfão da conversa
 * fecha como worker_lost antes de list/claim, para presença/despacho
 * não ficarem bloqueados por um worker morto. Waiting/takeover nunca
 * são stale; gate pendente também protege (espera vigente não morre).
 */
async function reapStaleActiveRun(
  store: RunStorePort,
  conversationId: string
): Promise<void> {
  const active = await store.findActiveRunForConversation(conversationId);
  if (!active) return;
  const now = new Date();
  if (!isRunStale(active, now)) return;
  if (await store.getPendingGate(active.id)) return;
  await reapStaleRun(store, active, now);
}

// ---------------------------------------------------------------------------
// Fila: enqueue / list / claim / discard.
// ---------------------------------------------------------------------------

export interface EnqueueResult {
  item: ServerQueueItem;
  /** Missão ativa que recebeu o registro; null = turno genérico depois. */
  runId: string | null;
  duplicate: boolean;
}

export async function enqueueServerMessage(input: {
  userId: string;
  conversationId: string;
  text: string;
  mode?: ServerQueueMode;
  clientId?: string;
  messagesPort?: ServerQueueMessagePort;
  runStore?: RunStorePort;
}): Promise<EnqueueResult> {
  const port = input.messagesPort ?? getMessages();
  const store = input.runStore ?? getRunStore();
  const mode: ServerQueueMode = input.mode === "steer" ? "steer" : "queue";
  const text = typeof input.text === "string" ? input.text : "";
  if (!text.trim()) {
    throw new ServerQueueError("texto_vazio", "Escreva uma mensagem para enfileirar.", 400);
  }
  if (text.length > SERVER_QUEUE_TEXT_MAX) {
    throw new ServerQueueError(
      "texto_longo_demais",
      "Essa mensagem é longa demais para a fila — envie em partes menores.",
      400
    );
  }
  const clientId =
    typeof input.clientId === "string" && input.clientId.trim()
      ? input.clientId.trim().slice(0, 128)
      : randomUUID();

  await requireOwnedConversation(port, input.userId, input.conversationId);

  // Idempotência: mesmo clientId já na fila OU já entregue devolve o
  // existente, sem duplicar linha nem evento (retry de queued só
  // conserta o message_queued se ele estiver ausente) —
  // exceto o upgrade queue→steer ("enviar agora") de item AINDA na
  // fila, que promove e sobe a época uma única vez. Item entregue
  // (claim já feito) nunca é promovido de novo: repetir o steer
  // devolve a lápide e o claim seguinte recusa — sem duplicar a
  // mensagem promovida nem subir a época outra vez.
  const existing = await port.findByClientId(input.conversationId, clientId);
  if (existing) {
    const existingItem = rowToItem(existing);
    const stillQueued = existing.metadata?.queueState === "queued";
    if (stillQueued && mode === "steer" && existingItem.mode !== "steer") {
      const promoted = await port.promoteQueuedToSteer(
        input.conversationId,
        existing.id
      );
      if (promoted) {
        const item = rowToItem(promoted);
        const run = await appendUserEventWithFreshEpoch(
          store,
          input.conversationId,
          (active) => ({
            runId: active.id,
            epoch: active.epoch,
            type: "message_queued",
            actor: "user",
            idempotencyKey: `${clientId}:steer`,
            advanceEpoch: true,
            payload: { messageId: item.id, mode: "steer", preview: previewOf(item.text) },
          })
        );
        return { item, runId: run?.id ?? null, duplicate: true };
      }
      // Saiu da fila entre a leitura e a promoção (claim concorrente):
      // devolve o que existia; o claim do outro lado é quem despacha.
    }
    // Retry de item ainda queued conserta o message_queued ausente
    // (linha gravou, evento falhou); entregue/pareado não registra.
    const run = stillQueued
      ? await ensureQueuedEventRecorded(store, input.conversationId, existingItem)
      : await store.findActiveRunForConversation(input.conversationId);
    return { item: existingItem, runId: run?.id ?? null, duplicate: true };
  }

  const inserted = await port.insertQueuedIfAllowed({
    id: randomUUID(),
    conversationId: input.conversationId,
    text,
    metadata: {
      queueState: "queued",
      queueMode: mode,
      clientId,
      queuedAt: new Date().toISOString(),
    },
    clientId,
    cap: SERVER_QUEUE_MAX,
  });
  if (!inserted) {
    // Corrida: ou o mesmo clientId entrou primeiro, ou a fila encheu.
    const raced = await port.findByClientId(input.conversationId, clientId);
    if (raced) {
      const racedItem = rowToItem(raced);
      // Mesmo conserto do retry: quem perdeu a corrida garante o
      // evento do item queued (append idempotente, uma vez só).
      const run =
        raced.metadata?.queueState === "queued"
          ? await ensureQueuedEventRecorded(store, input.conversationId, racedItem)
          : await store.findActiveRunForConversation(input.conversationId);
      return { item: racedItem, runId: run?.id ?? null, duplicate: true };
    }
    throw new ServerQueueError(
      "fila_cheia",
      `A fila já tem ${SERVER_QUEUE_MAX} mensagens esperando — aguarde uma ser enviada ou descarte uma delas.`,
      409
    );
  }

  const item = rowToItem(inserted);
  // Missão ativa: registra no log. Steer sobe a época (o passo em
  // andamento perde o fencing; gate pendente continua pendente).
  const run = await appendUserEventWithFreshEpoch(store, input.conversationId, (active) => ({
    runId: active.id,
    epoch: active.epoch,
    type: "message_queued",
    actor: "user",
    idempotencyKey: clientId,
    advanceEpoch: mode === "steer",
    payload: { messageId: item.id, mode, preview: previewOf(text) },
  }));
  return { item, runId: run?.id ?? null, duplicate: false };
}

export async function listServerQueue(input: {
  userId: string;
  conversationId: string;
  messagesPort?: ServerQueueMessagePort;
  runStore?: RunStorePort;
}): Promise<ServerQueueItem[]> {
  const port = input.messagesPort ?? getMessages();
  await requireOwnedConversation(port, input.userId, input.conversationId);
  await reapStaleActiveRun(input.runStore ?? getRunStore(), input.conversationId);
  // Claim expirado sem pareamento volta antes da leitura: a lista já
  // mostra o item para redrenar.
  await requeueExpiredClaims(port, input.conversationId);
  const rows = await port.listQueued(input.conversationId);
  return rows
    .map(rowToItem)
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
}

export interface ClaimResult {
  claimed: boolean;
  item: ServerQueueItem | null;
  runId: string | null;
  /** False só se o registro no log falhou após o claim (item já é seu). */
  eventRecorded: boolean;
}

export async function claimServerMessage(input: {
  userId: string;
  conversationId: string;
  itemId: string;
  messagesPort?: ServerQueueMessagePort;
  runStore?: RunStorePort;
}): Promise<ClaimResult> {
  const port = input.messagesPort ?? getMessages();
  const store = input.runStore ?? getRunStore();
  await requireOwnedConversation(port, input.userId, input.conversationId);
  await reapStaleActiveRun(store, input.conversationId);

  // Antes de reivindicar: claim expirado sem pareamento volta para a
  // fila — inclusive o próprio item, que pode ser reivindicado de
  // novo (redespacho) em vez de ficar delivered sem turno.
  await requeueExpiredClaims(port, input.conversationId);
  const claimedAt = new Date();
  const claimedRow = await port.claimQueued(input.conversationId, input.itemId, {
    claimedAt: claimedAt.toISOString(),
    claimExpiresAt: new Date(
      claimedAt.getTime() + SERVER_QUEUE_CLAIM_LEASE_MS
    ).toISOString(),
  });
  if (!claimedRow) {
    // Já reivindicado (delivered)/descartado: uma vez só, sem duplicar.
    return { claimed: false, item: null, runId: null, eventRecorded: false };
  }
  const item = rowToItem(claimedRow);

  // O item já saiu da fila e pertence a quem reivindicou: falha ao
  // registrar a entrega NÃO pode perder a mensagem. Tenta com época
  // fresca; se ainda assim falhar, devolve eventRecorded:false
  // nomeado no resultado (nunca silêncio) e o despacho segue.
  let run: RunRecord | null = null;
  let eventRecorded = true;
  try {
    run = await appendUserEventWithFreshEpoch(store, input.conversationId, (active) => ({
      runId: active.id,
      epoch: active.epoch,
      type: "message_delivered",
      actor: "user",
      idempotencyKey: item.clientId ? `${item.clientId}:delivered` : null,
      payload: { messageId: item.id, mode: item.mode },
    }));
    if (!run) eventRecorded = false; // sem missão ativa: nada a registrar
  } catch {
    eventRecorded = false;
  }
  return { claimed: true, item, runId: run?.id ?? null, eventRecorded };
}

export async function discardServerMessage(input: {
  userId: string;
  conversationId: string;
  itemId: string;
  messagesPort?: ServerQueueMessagePort;
}): Promise<{ discarded: boolean }> {
  const port = input.messagesPort ?? getMessages();
  await requireOwnedConversation(port, input.userId, input.conversationId);
  const deleted = await port.deleteQueued(input.conversationId, input.itemId);
  return { discarded: deleted !== null };
}

// ---------------------------------------------------------------------------
// Stop: terminal, cancela gate pendente na mesma transação, idempotente.
// ---------------------------------------------------------------------------

export type StopResult =
  | {
      stopped: true;
      runId: string;
      runIds: string[];
      status: "stopped";
      /** Gate pendente cancelado pelo stop (nomeado na tela), se havia. */
      gateCancelledKind: string | null;
      /** True quando não havia run ainda e o stop virou lápide. */
      tombstone?: boolean;
      /** Tarefa parada nomeada (humanizada); null na lápide. */
      objective: string | null;
      /** Texto gravado no histórico (linha assistant do stop). */
      message: string;
      messageId: string | null;
      /** False só se gravar o aviso falhou após parar (nomeado). */
      messagePersisted: boolean;
    }
  | {
      stopped: false;
      reason: string;
      message: string;
      status: "not_stopped";
      /** Retry de stop já feito: aviso gravado, para exibir sem duplicar. */
      objective?: string | null;
      runId?: string | null;
      runIds?: string[];
      stopMessage?: string | null;
      messageId?: string | null;
      messagePersisted?: boolean;
    };

const TOMBSTONE_OBJECTIVE =
  "execução interrompida pelo usuário antes do primeiro passo";

/** Objetivos que não nomeiam tarefa nenhuma (sentinela/default da tool). */
const NON_NAMING_OBJECTIVES = new Set([
  TOMBSTONE_OBJECTIVE,
  "tarefa no navegador remoto",
]);

/** Teto do loop que para TODOS os runs ativos do bot (anti-loop infinito). */
const STOP_BOT_RUNS_MAX = 20;

/**
 * Grava o aviso do stop como linha assistant idempotente por runId
 * na conversa onde o usuário parou — sobrevive a reload e o cliente
 * exibe o mesmo texto/id sem duplicar. Falha ao gravar NÃO desfaz a
 * parada: devolve o texto com messagePersisted:false nomeado.
 */
async function persistStopMessage(
  port: ServerQueueMessagePort,
  conversationId: string,
  runs: RunRecord[],
  gateCancelledKind: string | null,
  objectiveHint?: string | null
): Promise<{
  objective: string | null;
  message: string;
  messageId: string | null;
  messagePersisted: boolean;
}> {
  const primary = runs[0]!;
  // Nomeia a tarefa de verdade: primeiro objetivo real entre TODOS os
  // runs parados, na ordem recebida (run da tela/conversa primeiro,
  // depois os do bot). Sem objetivo real (lápide/genérico), vale o
  // hint do objetivo que a tela lia ao parar — nunca por cima de um
  // objetivo real do servidor.
  const realObjective = runs
    .map((run) => run.objective?.trim())
    .find((o) => o && !NON_NAMING_OBJECTIVES.has(o));
  // Sem objetivo real (turno comum, modelo pensando): nomeia pela
  // última mensagem do usuário gravada na conversa — o servidor já
  // tem esse texto, o cliente não precisa mandar hint.
  const hint = realObjective
    ? undefined
    : objectiveHint?.trim() ||
      (await port.lastUserText?.(conversationId).catch(() => null))?.trim();
  const rawObjective =
    realObjective ??
    (hint && !NON_NAMING_OBJECTIVES.has(hint) ? hint : undefined);
  const objective = rawObjective
    ? humanizeActivityText(rawObjective, { maxLength: 140 }) || null
    : null;
  const content = stopOutcomeMessage({
    kind: "stopped",
    status: "stopped",
    gateCancelledKind,
    objective,
  });
  try {
    const row = await port.insertStopMessageIfAbsent({
      id: randomUUID(),
      conversationId,
      content,
      metadata: {
        origin: "stop",
        stopRunId: primary.id,
        stopRunIds: runs.map((run) => run.id),
        ...(objective ? { objective } : {}),
      },
      runIds: runs.map((run) => run.id),
    });
    return {
      objective,
      message: row.content,
      messageId: row.id,
      messagePersisted: true,
    };
  } catch {
    return { objective, message: content, messageId: null, messagePersisted: false };
  }
}

export async function stopActiveRun(input: {
  userId: string;
  conversationId: string;
  botId?: string | null;
  /**
   * Cliente confirma que havia um turno em execução na tela ao pedir
   * stop. Sem run ativo ainda (modelo pensando, passo não criou run),
   * o stop grava uma lápide (run já parado) para o passo tardio cair
   * no fencing em vez de executar ~20s depois e formar gate pós-stop.
   */
  executionInFlight?: boolean;
  /**
   * Objetivo que a tela lia ao parar: nomeia o aviso gravado só
   * quando nenhum run parado tem objetivo real (lápide/genérico).
   */
  objectiveHint?: string | null;
  messagesPort?: ServerQueueMessagePort;
  runStore?: RunStorePort;
}): Promise<StopResult> {
  const port = input.messagesPort ?? getMessages();
  const store = input.runStore ?? getRunStore();
  const conversation = await requireOwnedConversation(
    port,
    input.userId,
    input.conversationId
  );

  // Uma verdade só: para o run da conversa E o run do bot (sala pode
  // falar numa conversa e o bot executar na conversa da sessão).
  // Antes, havendo run na conversa da sala, o fallback do bot nem era
  // consultado e o passo do bot seguia vivo após o stop.
  const candidates = new Map<string, RunRecord>();
  const conversationRun = await store.findActiveRunForConversation(
    input.conversationId
  );
  if (conversationRun) candidates.set(conversationRun.id, conversationRun);
  const botId = input.botId ?? conversation.botId;
  let botVerified = false;
  if (botId) {
    const botOwner = await port.getBotOwner(botId);
    if (botOwner === input.userId) {
      botVerified = true;
      const botRun = await store.findActiveRunForBot(botId);
      if (botRun && botRun.userId === input.userId) {
        candidates.set(botRun.id, botRun);
      }
    }
  }

  if (candidates.size === 0) {
    if (input.executionInFlight) {
      const latest = await store.findLatestRunForConversation(
        input.conversationId
      );
      if (latest?.status === "stopped") {
        // Retry do stop (resposta perdida/duplo clique): devolve o
        // aviso já gravado — idempotente por runId, sem duplicar.
        const persisted = await persistStopMessage(
          port,
          input.conversationId,
          [latest],
          null,
          input.objectiveHint
        );
        return {
          stopped: false,
          reason: "ja_parado",
          message: "A execução já estava parada.",
          status: "not_stopped",
          objective: persisted.objective,
          runId: latest.id,
          runIds: [latest.id],
          stopMessage: persisted.message,
          messageId: persisted.messageId,
          messagePersisted: persisted.messagePersisted,
        };
      }
      try {
        const tombstone = await createRun(store, {
          userId: input.userId,
          botId: botId ?? null,
          conversationId: input.conversationId,
          objective: TOMBSTONE_OBJECTIVE,
          createdBy: "user",
        });
        const { run: stopped } = await appendRunEvent(store, {
          runId: tombstone.id,
          epoch: tombstone.epoch,
          type: "run_stopped",
          actor: "user",
          advanceEpoch: true,
          payload: { reason: "usuário pediu para parar antes do primeiro passo" },
        });
        const persisted = await persistStopMessage(
          port,
          input.conversationId,
          [stopped],
          null,
          input.objectiveHint
        );
        return {
          stopped: true,
          runId: stopped.id,
          runIds: [stopped.id],
          status: "stopped",
          gateCancelledKind: null,
          tombstone: true,
          ...persisted,
        };
      } catch (err) {
        // Corrida: um passo criou o run ativo entre a leitura e a
        // lápide — para esse run pelo caminho normal abaixo.
        const raced = await store.findActiveRunForConversation(
          input.conversationId
        );
        if (!raced) throw err;
        candidates.set(raced.id, raced);
      }
    } else {
      // Idempotente: parar sem nada em execução nomeia e sai.
      return {
        stopped: false,
        reason: "nada_em_execucao",
        message: "Não há nada em execução para parar agora.",
        status: "not_stopped",
      };
    }
  }

  const stoppedIds: string[] = [];
  let gateCancelledKind: string | null = null;
  const stopOne = async (candidate: RunRecord): Promise<boolean> => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const run = attempt === 0 ? candidate : await store.getRun(candidate.id);
      if (!run || run.status === "stopped") return false;
      const pendingGate = await store.getPendingGate(run.id);
      try {
        const { run: updated } = await appendRunEvent(store, {
          runId: run.id,
          epoch: run.epoch,
          type: "run_stopped",
          actor: "user",
          advanceEpoch: true,
          payload: { reason: "usuário pediu para parar" },
        });
        stoppedIds.push(updated.id);
        if (pendingGate && !gateCancelledKind) {
          gateCancelledKind = pendingGate.kind;
        }
        return true;
      } catch (err) {
        if (err instanceof StaleRunEpochError || err instanceof RunTransitionError) {
          continue; // época mudou ou terminou no meio: relê e decide
        }
        throw err;
      }
    }
    return false;
  };
  // Run da tela/conversa primeiro (nomeia o aviso), depois o do bot.
  for (const candidate of candidates.values()) {
    await stopOne(candidate);
  }
  // TODOS os runs ativos do bot, não só o mais recente: a leitura por
  // bot devolve um por vez, então para e relê até esgotar (com teto).
  // Antes, run antigo do bot em outra conversa seguia vivo pós-stop e
  // ressuscitava a presença/execução na sala.
  if (botVerified && botId) {
    for (let extra = 0; extra < STOP_BOT_RUNS_MAX; extra++) {
      const next = await store.findActiveRunForBot(botId);
      if (!next || next.userId !== input.userId || candidates.has(next.id)) break;
      candidates.set(next.id, next);
      if (!(await stopOne(next))) break;
    }
  }
  if (stoppedIds.length === 0) {
    const persisted = await persistStopMessage(
      port,
      input.conversationId,
      [...candidates.values()],
      gateCancelledKind,
      input.objectiveHint
    );
    return {
      stopped: false,
      reason: "ja_parado",
      message: "A execução já estava parada.",
      status: "not_stopped",
      objective: persisted.objective,
      runId: [...candidates.keys()][0] ?? null,
      runIds: [...candidates.keys()],
      stopMessage: persisted.message,
      messageId: persisted.messageId,
      messagePersisted: persisted.messagePersisted,
    };
  }
  const persisted = await persistStopMessage(
    port,
    input.conversationId,
    stoppedIds
      .map((id) => candidates.get(id))
      .filter((run): run is RunRecord => Boolean(run)),
    gateCancelledKind,
    input.objectiveHint
  );
  return {
    stopped: true,
    runId: stoppedIds[0],
    runIds: stoppedIds,
    status: "stopped",
    gateCancelledKind,
    ...persisted,
  };
}
