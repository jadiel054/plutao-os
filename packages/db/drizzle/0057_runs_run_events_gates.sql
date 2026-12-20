-- Migration 0057: runs + run_events + gates — Fatia A do plano
-- plano-arquitetura-loop-gate-card-2026-12-20 (§4.1/§5.1).
--
-- runs: a missão/tarefa do bot como objeto persistido. status é CACHE
-- da redução (fold) de run_events, atualizado na mesma transação da
-- escrita do evento; last_seq é o cursor desse cache (CAS). epoch é o
-- fencing: escrita de época velha é rejeitada.
-- run_events: log append-only tipado (tipos fechados), payload sem
-- segredo, seq monotônico por run, idempotência por (run, chave).
-- gates: interrupção persistida (login/aprovação/desafio); no máximo
-- UM gate pending por run (índice único parcial) — o card seguro/manual
-- passa a ser renderização deste objeto na Fatia B.
--
-- ORDEM OBRIGATÓRIA: aplicar esta migration ANTES do merge/deploy do
-- código da Fatia A. O código novo falha FECHADO sem as tabelas (erro
-- de leitura/escrita de estado lança; o loop não executa passo sem
-- registrar o run) — não há fail-open silencioso por desenho.
--
-- Aplicar no SQL Editor do Neon (padrão da casa), POR UM
-- AGENTE/OPERADOR AUTORIZADO. Idempotente (IF NOT EXISTS).
-- Rollback: DROP TABLE IF EXISTS gates; DROP TABLE IF EXISTS
-- run_events; DROP TABLE IF EXISTS runs;

CREATE TABLE IF NOT EXISTS "runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
  "bot_id" uuid REFERENCES "agents"("id") ON DELETE SET NULL,
  "conversation_id" uuid REFERENCES "conversations"("id") ON DELETE SET NULL,
  "objective" text NOT NULL,
  "status" text DEFAULT 'queued' NOT NULL,
  "epoch" integer DEFAULT 1 NOT NULL,
  "created_by" text DEFAULT 'harness' NOT NULL,
  "supersedes_run_id" uuid REFERENCES "runs"("id") ON DELETE SET NULL,
  "dod" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "budget" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_seq" bigint DEFAULT 0 NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  "finished_at" timestamptz,
  CONSTRAINT "runs_status_check" CHECK ("status" IN ('queued','running','waiting_user','takeover','waiting_approval','completed','failed','stopped','superseded')),
  CONSTRAINT "runs_epoch_check" CHECK ("epoch" >= 1)
);

CREATE INDEX IF NOT EXISTS "runs_user_created_idx"
  ON "runs" ("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "runs_conversation_created_idx"
  ON "runs" ("conversation_id", "created_at");
CREATE INDEX IF NOT EXISTS "runs_bot_created_idx"
  ON "runs" ("bot_id", "created_at");
CREATE INDEX IF NOT EXISTS "runs_status_idx"
  ON "runs" ("status");
CREATE INDEX IF NOT EXISTS "runs_supersedes_idx"
  ON "runs" ("supersedes_run_id");
-- Um run vigente (não-terminal) por conversa.
CREATE UNIQUE INDEX IF NOT EXISTS "runs_conversation_active_uidx"
  ON "runs" ("conversation_id")
  WHERE "conversation_id" IS NOT NULL
    AND "status" NOT IN ('completed','failed','stopped','superseded');

CREATE TABLE IF NOT EXISTS "run_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL REFERENCES "runs"("id") ON DELETE CASCADE,
  "epoch" integer NOT NULL,
  "seq" bigint NOT NULL,
  "type" text NOT NULL,
  "actor" text DEFAULT 'harness' NOT NULL,
  "correlation_id" text,
  "idempotency_key" text,
  "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "run_events_type_check" CHECK ("type" IN ('plan_updated','thought','tool_started','tool_finished','observation','gate_opened','gate_resolved','gate_cancelled','takeover_started','takeover_ended','message_queued','message_delivered','run_completed','run_failed','run_stopped','run_superseded')),
  CONSTRAINT "run_events_actor_check" CHECK ("actor" IN ('model','harness','user','tool'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "run_events_run_seq_uidx"
  ON "run_events" ("run_id", "seq");
CREATE UNIQUE INDEX IF NOT EXISTS "run_events_run_idempotency_uidx"
  ON "run_events" ("run_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "run_events_run_created_idx"
  ON "run_events" ("run_id", "created_at");

CREATE TABLE IF NOT EXISTS "gates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_id" uuid NOT NULL REFERENCES "runs"("id") ON DELETE CASCADE,
  "epoch" integer NOT NULL,
  "kind" text NOT NULL,
  "platform" text,
  "origin" text,
  "account_label" text,
  "status" text DEFAULT 'pending' NOT NULL,
  "expires_at" timestamptz,
  "resolved_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "gates_kind_check" CHECK ("kind" IN ('login_password','login_code','manual_login','approval','challenge')),
  CONSTRAINT "gates_status_check" CHECK ("status" IN ('pending','resolved','expired','cancelled'))
);

-- Um gate pendente por run — garantido pelo banco.
CREATE UNIQUE INDEX IF NOT EXISTS "gates_run_pending_uidx"
  ON "gates" ("run_id")
  WHERE "status" = 'pending';
CREATE INDEX IF NOT EXISTS "gates_run_created_idx"
  ON "gates" ("run_id", "created_at");
CREATE INDEX IF NOT EXISTS "gates_status_expires_idx"
  ON "gates" ("status", "expires_at");
