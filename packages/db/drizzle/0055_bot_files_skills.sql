-- Migration 0055: bot_files + bot_skills — arquivos e skills do bot (Fatia C)
--
-- bot_files: texto extraído no servidor de PDF/Markdown/Excel/CSV/texto
-- enviados na config do bot (binário original NÃO é persistido), com
-- ownership duplo (user_id + bot_id). Conteúdo é dado não confiável do
-- usuário: entra no prompt rotulado como contexto, nunca como instrução
-- de sistema.
-- bot_skills: estado liga/desliga por bot das skills do catálogo em código
-- (lib/bots/skills.ts — formato próprio inspirado em Anthropic Skills).
--
-- Aplicar no SQL Editor do Neon (padrão da casa), POR UM
-- AGENTE/OPERADOR AUTORIZADO. Idempotente (IF NOT EXISTS). Sem as
-- tabelas, as telas de arquivos/skills respondem "ainda não ativado" e o
-- chat/missões seguem sem esses blocos — nada quebra.
-- Rollback: DROP TABLE IF EXISTS bot_skills; DROP TABLE IF EXISTS bot_files;

CREATE TABLE IF NOT EXISTS "bot_files" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "bot_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE CASCADE,
  "file_name" text NOT NULL,
  "kind" text NOT NULL,
  "mime_type" text,
  "size_bytes" integer DEFAULT 0 NOT NULL,
  "extracted_text" text NOT NULL,
  "extracted_chars" integer DEFAULT 0 NOT NULL,
  "truncated" boolean DEFAULT false NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "bot_files_bot_created_idx"
  ON "bot_files" ("bot_id", "created_at");

CREATE INDEX IF NOT EXISTS "bot_files_user_id_idx"
  ON "bot_files" ("user_id");

CREATE TABLE IF NOT EXISTS "bot_skills" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "bot_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE CASCADE,
  "skill_slug" text NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "bot_skills_bot_slug_uidx"
  ON "bot_skills" ("bot_id", "skill_slug");

CREATE INDEX IF NOT EXISTS "bot_skills_user_id_idx"
  ON "bot_skills" ("user_id");
