-- 0038 — Inbox processável da rede interna dos bots (companheira da 0037).
--
-- Mensagens destinadas a um bot viram um item de inbox idempotente: a coluna
-- `processing_mission_id` aponta para a missão durável criada para processá-la
-- (chave de idempotência `inbox:<message_id>` em missions). `status` registra o
-- ciclo real: pending → queued → processed | failed | dropped.
--
-- Aditiva e idempotente. Não altera tabelas anteriores além de colunas novas.
-- Aplicação manual no Neon (URL direta, nunca pooled).

ALTER TABLE "bot_messages" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'pending' NOT NULL;
--> statement-breakpoint
ALTER TABLE "bot_messages" ADD COLUMN IF NOT EXISTS "processing_mission_id" uuid;
--> statement-breakpoint
ALTER TABLE "bot_messages" ADD COLUMN IF NOT EXISTS "processed_at" timestamp with time zone;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'bot_messages_processing_mission_fk'
  ) THEN
    ALTER TABLE "bot_messages"
      ADD CONSTRAINT "bot_messages_processing_mission_fk"
      FOREIGN KEY ("processing_mission_id") REFERENCES "missions"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_messages_processing_mission_idx" ON "bot_messages" ("processing_mission_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_messages_inbox_idx" ON "bot_messages" ("recipient_kind", "recipient_id", "status");
