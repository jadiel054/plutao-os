/**
 * Runs / run_events / gates (migration 0057 — Fatia A do plano
 * plano-arquitetura-loop-gate-card-2026-12-20, §4.1/§5.1).
 *
 * Um run, um log, uma verdade:
 * - `runs` é a missão/tarefa do bot; `status` é CACHE da redução (fold)
 *   de `run_events`, atualizado na mesma transação da escrita do evento.
 *   `last_seq` é o cursor desse cache (CAS da escrita transacional).
 * - `run_events` é o log append-only tipado, sem segredo no payload.
 * - `gates` é a interrupção persistida (login/aprovação/desafio); no
 *   máximo UM gate `pending` por run (índice único parcial).
 *
 * Máquina de estados e tipos fechados vivem em @plutao/domain (runs);
 * os CHECKs abaixo são a mesma lista, como última linha no banco.
 */
import {
  pgTable,
  text,
  timestamp,
  uuid,
  jsonb,
  integer,
  bigint,
  index,
  uniqueIndex,
  check,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users, agents, conversations } from "./schema";

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Dono do run. Nullable: caminhos legados sem usuário resolvido. */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** Bot executor (agents). null = agente principal (Nix), como em missions/conversations. */
    botId: uuid("bot_id").references(() => agents.id, { onDelete: "set null" }),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    objective: text("objective").notNull(),
    /** Máquina fechada (@plutao/domain): queued|running|waiting_user|takeover|waiting_approval|completed|failed|stopped|superseded. */
    status: text("status").notNull().default("queued"),
    /** Época de fencing: toda escrita carrega (run_id, epoch); época velha é rejeitada. */
    epoch: integer("epoch").notNull().default(1),
    /** Quem criou: "user" | "harness" | "bot" | "schedule" (texto curto, sem FK). */
    createdBy: text("created_by").notNull().default("harness"),
    /** Run anterior substituído por este (pedido novo = run novo, histórico visível). */
    supersedesRunId: uuid("supersedes_run_id").references(
      (): AnyPgColumn => runs.id,
      { onDelete: "set null" }
    ),
    /** DoD: { criterion, evidence[] } — run_completed exige evidência. */
    dod: jsonb("dod").notNull().default({}),
    /** Orçamento/progresso: { steps, slices, ... } (renova com progresso). */
    budget: jsonb("budget").notNull().default({}),
    /** Cursor do fold: seq do último evento aplicado ao cache de status. */
    lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("runs_user_created_idx").on(t.userId, t.createdAt),
    index("runs_conversation_created_idx").on(t.conversationId, t.createdAt),
    index("runs_bot_created_idx").on(t.botId, t.createdAt),
    index("runs_status_idx").on(t.status),
    index("runs_supersedes_idx").on(t.supersedesRunId),
    /** Um run vigente (não-terminal) por conversa — o "run vigente" do §4.1. */
    uniqueIndex("runs_conversation_active_uidx")
      .on(t.conversationId)
      .where(
        sql`"conversation_id" IS NOT NULL AND "status" NOT IN ('completed','failed','stopped','superseded')`
      ),
    check(
      "runs_status_check",
      sql`${t.status} IN ('queued','running','waiting_user','takeover','waiting_approval','completed','failed','stopped','superseded')`
    ),
    check("runs_epoch_check", sql`${t.epoch} >= 1`),
  ]
);

export const runEvents = pgTable(
  "run_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    epoch: integer("epoch").notNull(),
    /** Monotônico por run (unique run+seq; escrita com CAS em runs.last_seq). */
    seq: bigint("seq", { mode: "number" }).notNull(),
    /** Tipo fechado (@plutao/domain RUN_EVENT_TYPES). */
    type: text("type").notNull(),
    /** "model" | "harness" | "user" | "tool". */
    actor: text("actor").notNull().default("harness"),
    correlationId: text("correlation_id"),
    /** Retry seguro: mesma chave no mesmo run = mesmo evento, sem duplicar. */
    idempotencyKey: text("idempotency_key"),
    /** Payload tipado SEM segredo (sanitizado na escrita). */
    payload: jsonb("payload").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("run_events_run_seq_uidx").on(t.runId, t.seq),
    uniqueIndex("run_events_run_idempotency_uidx")
      .on(t.runId, t.idempotencyKey)
      .where(sql`"idempotency_key" IS NOT NULL`),
    index("run_events_run_created_idx").on(t.runId, t.createdAt),
    check(
      "run_events_type_check",
      sql`${t.type} IN ('plan_updated','thought','tool_started','tool_finished','observation','gate_opened','gate_resolved','gate_cancelled','takeover_started','takeover_ended','message_queued','message_delivered','run_completed','run_failed','run_stopped','run_superseded')`
    ),
    check(
      "run_events_actor_check",
      sql`${t.actor} IN ('model','harness','user','tool')`
    ),
  ]
);

/**
 * Gates de interrupção do run (login/aprovação/desafio). NÃO confundir
 * com `write_gates` (aprovação de escrita externa, schema-gates.ts):
 * aqui é a espera do loop — o card seguro/manual é renderização do
 * gate `pending` do run vigente (Fatia B troca a leitura para cá).
 */
export const runGates = pgTable(
  "gates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    epoch: integer("epoch").notNull(),
    /** "login_password" | "login_code" | "manual_login" | "approval" | "challenge". */
    kind: text("kind").notNull(),
    /** Host/plataforma (ex.: kiwify.com.br). Nunca URL com query. */
    platform: text("platform"),
    /** Origem http(s) do gate (ex.: https://dashboard.kiwify.com.br). */
    origin: text("origin"),
    /** Rótulo mascarado da conta, quando conhecido. Nunca o segredo. */
    accountLabel: text("account_label"),
    /** "pending" | "resolved" | "expired" | "cancelled". */
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /** Um gate pendente por run — garantido pelo banco. */
    uniqueIndex("gates_run_pending_uidx")
      .on(t.runId)
      .where(sql`"status" = 'pending'`),
    index("gates_run_created_idx").on(t.runId, t.createdAt),
    index("gates_status_expires_idx").on(t.status, t.expiresAt),
    check(
      "gates_kind_check",
      sql`${t.kind} IN ('login_password','login_code','manual_login','approval','challenge')`
    ),
    check(
      "gates_status_check",
      sql`${t.status} IN ('pending','resolved','expired','cancelled')`
    ),
  ]
);

export type RunRow = typeof runs.$inferSelect;
export type RunEventRow = typeof runEvents.$inferSelect;
export type RunGateRow = typeof runGates.$inferSelect;
