-- 0037_bot_operators.sql
-- Bots como trabalhadores digitais: identidade corporativa, avatar persistente,
-- workspace próprio, rede interna de comunicação e memória durável por bot.
-- Aplicação MANUAL no Neon pelo mantenedor (padrão do projeto) — nunca pooled.
--
-- Aditiva e idempotente; nenhum dado existente é reescrito.
--  * agents.avatar_url: imagem persistida (Vercel Blob) além do emoji/iniciais.
--  * agents.handle: endereço interno único por usuário no domínio lógico
--    `plutao.internal` (identidade corporativa; não é e-mail externo).
--  * agents.autonomy_level: nível de autonomia declarado do bot.
--  * missions.bot_id: vínculo da missão com o bot executor (runtime durável).
--  * bot_workspace_files: arquivos persistentes do workspace do bot (DB, não
--    filesystem efêmero).
--  * bot_messages: rede interna real (remetente, destinatário, tipo, vínculo
--    opcional com missão/tarefa, leitura).
--  * bot_memories: memória durável por bot, isolada por bot e por usuário.

ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "avatar_url" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "handle" text;
--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "autonomy_level" text DEFAULT 'standard' NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "agents_user_handle_uidx" ON "agents" ("user_id", "handle");
--> statement-breakpoint
ALTER TABLE "missions" ADD COLUMN IF NOT EXISTS "bot_id" uuid;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'missions_bot_id_agents_id_fk'
  ) THEN
    ALTER TABLE "missions"
      ADD CONSTRAINT "missions_bot_id_agents_id_fk"
      FOREIGN KEY ("bot_id") REFERENCES "agents"("id") ON DELETE SET NULL;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "missions_bot_id_idx" ON "missions" ("bot_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_workspace_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "bot_id" uuid NOT NULL,
  "path" text NOT NULL,
  "content" text NOT NULL,
  "mime" text DEFAULT 'text/plain' NOT NULL,
  "size" integer NOT NULL,
  "source" text DEFAULT 'user' NOT NULL,
  "mission_id" uuid,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bot_workspace_files_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "bot_workspace_files_bot_id_agents_id_fk"
    FOREIGN KEY ("bot_id") REFERENCES "agents"("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bot_workspace_files_bot_path_uidx" ON "bot_workspace_files" ("bot_id", "path");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_workspace_files_user_id_idx" ON "bot_workspace_files" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "sender_kind" text NOT NULL,
  "sender_id" uuid,
  "sender_label" text,
  "recipient_kind" text NOT NULL,
  "recipient_id" uuid,
  "recipient_label" text,
  "kind" text DEFAULT 'message' NOT NULL,
  "subject" text,
  "body" text NOT NULL,
  "mission_id" uuid,
  "task_id" uuid,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "read_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bot_messages_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "bot_messages_sender_id_agents_id_fk"
    FOREIGN KEY ("sender_id") REFERENCES "agents"("id") ON DELETE SET NULL,
  CONSTRAINT "bot_messages_recipient_id_agents_id_fk"
    FOREIGN KEY ("recipient_id") REFERENCES "agents"("id") ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_messages_user_created_idx" ON "bot_messages" ("user_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_messages_recipient_created_idx" ON "bot_messages" ("recipient_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_messages_sender_created_idx" ON "bot_messages" ("sender_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_messages_mission_id_idx" ON "bot_messages" ("mission_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_memories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "bot_id" uuid NOT NULL,
  "content" text NOT NULL,
  "kind" text DEFAULT 'confirmed' NOT NULL,
  "source" text DEFAULT 'user' NOT NULL,
  "status" text DEFAULT 'active' NOT NULL,
  "mission_id" uuid,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "bot_memories_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "bot_memories_bot_id_agents_id_fk"
    FOREIGN KEY ("bot_id") REFERENCES "agents"("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_memories_bot_created_idx" ON "bot_memories" ("bot_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_memories_user_id_idx" ON "bot_memories" ("user_id");
