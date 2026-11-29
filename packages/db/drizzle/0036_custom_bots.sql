-- 0036_custom_bots.sql
-- Bots personalizados independentes do agente principal (Nix).
-- Aplicação MANUAL no Neon pelo mantenedor (padrão do projeto) — nunca pooled.
--
-- Aditiva e idempotente:
--  * `agents` ganha campos de bot; linhas existentes ficam com kind='primary'
--    (DEFAULT) e continuam sendo o perfil do Nix.
--  * `conversations.bot_id` é nullable e referencia agents(id) com
--    ON DELETE SET NULL: apagar um bot NÃO apaga o histórico da conversa,
--    apenas devolve a conversa ao agente principal.
-- Nenhum dado existente é reescrito.

ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'primary' NOT NULL;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "avatar" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "instructions" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "tools" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "knowledge" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "model" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "memory_enabled" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "welcome_message" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "is_favorite" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "is_archived" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active' NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agents_user_kind_idx" ON "agents" ("user_id", "kind");
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN IF NOT EXISTS "bot_id" uuid;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_bot_id_agents_id_fk'
  ) THEN
    ALTER TABLE "conversations"
      ADD CONSTRAINT "conversations_bot_id_agents_id_fk"
      FOREIGN KEY ("bot_id") REFERENCES "agents"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversations_bot_id_idx" ON "conversations" ("bot_id");
