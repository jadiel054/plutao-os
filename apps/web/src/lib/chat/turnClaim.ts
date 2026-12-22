/**
 * TURNO IDEMPOTENTE (PR-2) — claim atômico do turno na mensagem
 * pré-persistida (a mesma linha da fila, metadata.clientId).
 *
 * O cliente pré-grava a mensagem (enqueue+claim = delivered) e manda
 * o MESMO clientId no corpo do turno. Antes de executar qualquer
 * coisa, o servidor reivindica a linha com UPDATE condicional:
 *
 *   queued/delivered (sem turnState) → queueState:"paired" +
 *   turnState:"executing" + turnStartedAt
 *
 * - Vencedor executa; o par do fim do turno vira turnState:"paired"
 *   (persistMessagePair por clientId, sem duplicar a mensagem).
 * - Duplicado concorrente (turnState executing vigente) → 409
 *   nomeado na rota, sem executar de novo.
 * - Já pareado (turnState/queueState paired) → 200 duplicate, sem
 *   reexecutar.
 * - paired/executing JÁ NO INÍCIO: turno longo (> lease de 2 min do
 *   claim da fila) nunca volta para a fila nem é redrenado — o
 *   requeue só mexe em delivered, e esta linha já não é delivered.
 * - Executing velho (>10 min, teto da rota é 300s): processo morreu
 *   no meio do turno; o claim pode ser retomado pela mesma condição
 *   atômica em vez de bloquear o clientId para sempre.
 * - Falha ANTES de executar (limite/modelo): finish released
 *   (turnState:"released", queueState segue paired — fila não
 *   redrena) e o mesmo clientId pode reivindicar de novo no retry.
 * - Sem linha (pré-gravação falhou/legado) ou sem clientId: compatível
 *   com o comportamento anterior — o turno executa e o par grava a
 *   linha já paired com o clientId, para o retry cair em duplicate.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { messages as messagesTable } from "@plutao/db";
import { getDb } from "@/lib/db";

export const TURN_EXECUTING_STALE_MS = 10 * 60_000;

export type ChatTurnClaimResult =
  | { kind: "claimed"; messageId: string }
  | { kind: "executing" }
  | { kind: "paired" }
  | { kind: "not_found" };

export interface TurnMessageRow {
  id: string;
  queueState: string | null;
  turnState: string | null;
  turnStartedAt: string | null;
}

export interface ChatTurnClaimPort {
  /**
   * UPDATE condicional único: só reivindica linha queued/delivered
   * sem turnState, ou executing vencido (turnStartedAt <= staleBefore).
   * Null = não reivindicou (duplicado, pareado ou inexistente).
   */
  tryClaimTurn(input: {
    conversationId: string;
    clientId: string;
    nowIso: string;
    staleBeforeIso: string;
  }): Promise<string | null>;
  findByClientId(
    conversationId: string,
    clientId: string
  ): Promise<TurnMessageRow | null>;
  /**
   * Fecha o claim executing: paired (turno concluído fora do par) ou
   * released (falhou antes de executar; retry pode reivindicar).
   * Condicional em turnState executing; false = já não era executing.
   */
  finishTurn(input: {
    conversationId: string;
    clientId: string;
    outcome: "paired" | "released";
  }): Promise<boolean>;
}

/** clientId do corpo do turno: string curta ou null (compatível). */
export function parseTurnClientId(value: unknown): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, 128)
    : null;
}

export class DrizzleChatTurnClaim implements ChatTurnClaimPort {
  constructor(private readonly db: ReturnType<typeof getDb> = getDb()) {}

  async tryClaimTurn(
    input: Parameters<ChatTurnClaimPort["tryClaimTurn"]>[0]
  ): Promise<string | null> {
    const rows = await this.db
      .update(messagesTable)
      .set({
        metadata: sql`jsonb_set(jsonb_set(jsonb_set(coalesce(${messagesTable.metadata}, '{}'::jsonb), '{queueState}', '"paired"'::jsonb), '{turnState}', '"executing"'::jsonb), '{turnStartedAt}', to_jsonb(${input.nowIso}::text))`,
      })
      .where(
        and(
          eq(messagesTable.conversationId, input.conversationId),
          eq(messagesTable.role, "user"),
          sql`${messagesTable.metadata}->>'clientId' = ${input.clientId}`,
          sql`(
            (${messagesTable.metadata}->>'queueState' in ('queued', 'delivered')
              and ${messagesTable.metadata}->>'turnState' is null)
            or ${messagesTable.metadata}->>'turnState' = 'released'
            or (${messagesTable.metadata}->>'turnState' = 'executing'
              and case
                when ${messagesTable.metadata}->>'turnStartedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                then (${messagesTable.metadata}->>'turnStartedAt')::timestamptz <= ${input.staleBeforeIso}::timestamptz
                else false
              end)
          )`
        )
      )
      .returning({ id: messagesTable.id });
    return rows[0]?.id ?? null;
  }

  async findByClientId(
    conversationId: string,
    clientId: string
  ): Promise<TurnMessageRow | null> {
    const rows = await this.db
      .select({ id: messagesTable.id, metadata: messagesTable.metadata })
      .from(messagesTable)
      .where(
        and(
          eq(messagesTable.conversationId, conversationId),
          eq(messagesTable.role, "user"),
          sql`${messagesTable.metadata}->>'clientId' = ${clientId}`
        )
      )
      .orderBy(asc(messagesTable.createdAt))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const metadata =
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : {};
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    return {
      id: row.id,
      queueState: text(metadata.queueState),
      turnState: text(metadata.turnState),
      turnStartedAt: text(metadata.turnStartedAt),
    };
  }

  async finishTurn(
    input: Parameters<ChatTurnClaimPort["finishTurn"]>[0]
  ): Promise<boolean> {
    const rows = await this.db
      .update(messagesTable)
      .set({
        metadata: sql`jsonb_set(jsonb_set(coalesce(${messagesTable.metadata}, '{}'::jsonb), '{queueState}', '"paired"'::jsonb), '{turnState}', to_jsonb(${input.outcome}::text))`,
      })
      .where(
        and(
          eq(messagesTable.conversationId, input.conversationId),
          eq(messagesTable.role, "user"),
          sql`${messagesTable.metadata}->>'clientId' = ${input.clientId}`,
          sql`${messagesTable.metadata}->>'turnState' = 'executing'`
        )
      )
      .returning({ id: messagesTable.id });
    return rows.length > 0;
  }
}

let defaultPort: ChatTurnClaimPort | null = null;
function getPort(): ChatTurnClaimPort {
  defaultPort ??= new DrizzleChatTurnClaim();
  return defaultPort;
}

/**
 * Reivindica o turno pelo clientId. Erro de leitura/escrita LANÇA:
 * quem chama falha fechado (503 nomeado) em vez de executar um turno
 * que pode ser duplicado.
 */
export async function claimChatTurn(input: {
  conversationId: string;
  clientId: string;
  port?: ChatTurnClaimPort;
  now?: Date;
}): Promise<ChatTurnClaimResult> {
  const port = input.port ?? getPort();
  const now = input.now ?? new Date();
  // Duas voltas: corrida em que a linha muda entre o UPDATE e a
  // leitura (queued→executing do outro) resolve na segunda leitura.
  for (let attempt = 0; attempt < 2; attempt++) {
    const claimedId = await port.tryClaimTurn({
      conversationId: input.conversationId,
      clientId: input.clientId,
      nowIso: now.toISOString(),
      staleBeforeIso: new Date(now.getTime() - TURN_EXECUTING_STALE_MS).toISOString(),
    });
    if (claimedId) return { kind: "claimed", messageId: claimedId };
    const row = await port.findByClientId(input.conversationId, input.clientId);
    if (!row) return { kind: "not_found" };
    if (row.turnState === "executing") return { kind: "executing" };
    if (row.turnState === "released") continue; // reivindicável: tenta de novo
    if (row.turnState === "paired" || row.queueState === "paired") {
      return { kind: "paired" };
    }
    // queued/delivered sem turnState mas o UPDATE não pegou: corrida
    // de escrita concorrente — tenta reivindicar de novo uma vez.
  }
  return { kind: "executing" };
}

/** Fecha o claim do turno (paired/released). Best-effort do chamador. */
export async function finishChatTurn(input: {
  conversationId: string;
  clientId: string;
  outcome: "paired" | "released";
  port?: ChatTurnClaimPort;
}): Promise<boolean> {
  const port = input.port ?? getPort();
  return port.finishTurn(input);
}
