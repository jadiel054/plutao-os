-- Migration 0051: cofre do bot + mandatos + publicações (F4 do executor)
--
-- Problema: a F3 gera o vídeo aprovado com link, mas publicar no
-- Instagram exige (1) um lugar seguro para o token do Meta morar sem
-- voltar ao cliente/log/modelo, (2) um mandato escopado do Jadiel
-- (publicar até N/dia, só conta declarada no cadastro de afiliado, só
-- item aprovado) para a rotina não virar cascata de cartões nem
-- execução silenciosa, e (3) registro de evidência da publicação.
--
-- Decisão: três tabelas novas, nenhuma alteração nas existentes.
-- - bot_credentials: cofre por bot (site/rótulo, usuário mascarado,
--   segredo cifrado AES-256-GCM com a mesma chave de ambiente dos
--   tokens de conectores, último uso). Uma credencial ativa por
--   (usuário, bot, purpose) fora do genérico — salvar de novo rotaciona.
-- - bot_mandates: mandato por bot+capability com constraints jsonb,
--   expiração e revogação. Um ativo por (usuário, bot, capability).
-- - store_publications: uma linha por (vídeo, canal) com estado,
--   container/media/permalink e o gate+mandato que autorizaram.
--
-- Aplicar no SQL Editor do Neon (padrão da casa), POR UM
-- AGENTE/OPERADOR AUTORIZADO. Idempotente (IF NOT EXISTS). Sem as
-- tabelas, a aba Cofre e a publicação mostram "ainda não ativado" e
-- nada quebra (coleta/rodadas/vídeos seguem normais).
-- Rollback: DROP TABLE IF EXISTS store_publications;
--           DROP TABLE IF EXISTS bot_mandates;
--           DROP TABLE IF EXISTS bot_credentials;

CREATE TABLE IF NOT EXISTS "bot_credentials" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "bot_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE CASCADE,
  "site" text NOT NULL,
  "label" text NOT NULL,
  "username_masked" text,
  "purpose" text DEFAULT 'generic' NOT NULL,
  "secret_encrypted" text NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_used_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "bot_credentials_user_bot_idx"
  ON "bot_credentials" ("user_id", "bot_id");

CREATE UNIQUE INDEX IF NOT EXISTS "bot_credentials_user_bot_purpose_uidx"
  ON "bot_credentials" ("user_id", "bot_id", "purpose")
  WHERE "purpose" <> 'generic';

CREATE TABLE IF NOT EXISTS "bot_mandates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "bot_id" uuid NOT NULL REFERENCES "agents"("id") ON DELETE CASCADE,
  "capability" text NOT NULL,
  "constraints" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "granted_by" text DEFAULT 'jadiel' NOT NULL,
  "expires_at" timestamptz,
  "revoked_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "bot_mandates_user_bot_idx"
  ON "bot_mandates" ("user_id", "bot_id");

CREATE UNIQUE INDEX IF NOT EXISTS "bot_mandates_user_bot_capability_active_uidx"
  ON "bot_mandates" ("user_id", "bot_id", "capability")
  WHERE "revoked_at" IS NULL;

CREATE TABLE IF NOT EXISTS "store_publications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "video_id" uuid NOT NULL REFERENCES "store_videos"("id") ON DELETE CASCADE,
  "channel" text NOT NULL,
  "state" text DEFAULT 'publishing' NOT NULL,
  "account_id" text,
  "container_id" text,
  "media_id" text,
  "permalink" text,
  "gate_id" uuid,
  "mandate_id" uuid,
  "error" text,
  "published_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "store_publications_video_channel_uidx"
  ON "store_publications" ("video_id", "channel");

CREATE INDEX IF NOT EXISTS "store_publications_channel_state_idx"
  ON "store_publications" ("channel", "state");

CREATE INDEX IF NOT EXISTS "store_publications_published_at_idx"
  ON "store_publications" ("published_at" DESC);
