-- 0045 — Nix Autônomo v2: conhecimento PROFUNDO do repositório, pesquisa
-- externa com memória, distribuição justa do cron e supervisão auditável.
--
-- ADITIVA e IDEMPOTENTE (IF NOT EXISTS em tudo; nenhuma alteração em dados
-- ou estruturas existentes). Complementa a 0044 (estrutura + ciclo) com:
--
--   repo_analysis — análise de CONTEÚDO por arquivo (não apenas nome/caminho):
--     uma linha por (user_id, repo, path). `facts` carrega o que foi EXTRAÍDO
--     do conteúdo (exports, rotas, tabelas, tools, fluxos, providers).
--     `blob_sha` permite análise incremental por ARQUIVO (re-analisa só o que
--     mudou entre HEADs). `status` permite cobertura PROGRESSIVA com
--     checkpoints: analyzed | pending | failed. O objetivo é cobertura total
--     do repositório ao longo das execuções — nunca amostra disfarçada de
--     conhecimento completo.
--
--   repo_scan_state — cursor/checkpoint por (user_id, repo): último HEAD
--     totalmente varrido, último caminho processado (retomada) e timestamps.
--
--   research_sessions — memória de pesquisa externa: pergunta (dedup por
--     hash), fontes REALMENTE acessadas (com bytes e hash do conteúdo),
--     descobertas, alternativas avaliadas (prós/contras/custo/risco),
--     conclusões e vínculo com a sessão anterior (detecção de mudanças).
--
--   cron_cursors — distribuição JUSTA e rastreável da execução periódica:
--     o cursor por usuário elimina starvation (sempre os primeiros N da
--     lista) e evita ciclos duplicados/concorrentes indevidos.
--
--   supervision_actions — auditoria de cada decisão de supervisão (causa do
--     erro, tentativa, bot alvo, justificativa) com base para backoff e
--     deduplicação (nunca re-delegar a mesma falha em loop).
--
-- ROLLBACK (se necessário, pelo mantenedor no Neon):
--   DROP TABLE IF EXISTS supervision_actions;
--   DROP TABLE IF EXISTS cron_cursors;
--   DROP TABLE IF EXISTS research_sessions;
--   DROP TABLE IF EXISTS repo_scan_state;
--   DROP TABLE IF EXISTS repo_analysis;
--
-- APLICAÇÃO NO NEON: responsabilidade do mantenedor/ChatGPT com URL direta.

CREATE TABLE IF NOT EXISTS "repo_analysis" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "repo" text NOT NULL,
  "head_sha" text NOT NULL,
  "path" text NOT NULL,
  "blob_sha" text,
  "status" text NOT NULL DEFAULT 'pending',
  "analysis_kind" text NOT NULL DEFAULT 'content',
  "summary" text,
  "facts" jsonb NOT NULL DEFAULT '{}',
  "relations" jsonb NOT NULL DEFAULT '[]',
  "bytes" integer,
  "attempts" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "analyzed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "repo_analysis_user_repo_path_uidx"
  ON "repo_analysis" ("user_id", "repo", "path");
CREATE INDEX IF NOT EXISTS "repo_analysis_user_repo_status_idx"
  ON "repo_analysis" ("user_id", "repo", "status");
CREATE INDEX IF NOT EXISTS "repo_analysis_user_repo_head_idx"
  ON "repo_analysis" ("user_id", "repo", "head_sha");

CREATE TABLE IF NOT EXISTS "repo_scan_state" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "repo" text NOT NULL,
  "last_head_sha" text,
  "cursor_path" text,
  "coverage_total" integer NOT NULL DEFAULT 0,
  "coverage_analyzed" integer NOT NULL DEFAULT 0,
  "coverage_partial" integer NOT NULL DEFAULT 0,
  "coverage_unsupported" integer NOT NULL DEFAULT 0,
  "coverage_skipped" integer NOT NULL DEFAULT 0,
  "coverage_failed" integer NOT NULL DEFAULT 0,
  "last_full_scan_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "repo_scan_state_user_repo_uidx"
  ON "repo_scan_state" ("user_id", "repo");

CREATE TABLE IF NOT EXISTS "research_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "question_hash" text NOT NULL,
  "question" text NOT NULL,
  "topic" text NOT NULL,
  "status" text NOT NULL DEFAULT 'running',
  "sources" jsonb NOT NULL DEFAULT '[]',
  "findings" jsonb NOT NULL DEFAULT '[]',
  "alternatives" jsonb NOT NULL DEFAULT '[]',
  "conclusions" text,
  "previous_session_id" uuid,
  "changed_since_last" boolean,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone
);

-- NÃO-único: o histórico de sessões da MESMA pergunta é o que permite
-- detectar mudanças de tecnologia entre consultas (dedup é lógico, por
-- session mais recente — nunca restrição de unicidade).
CREATE INDEX IF NOT EXISTS "research_sessions_user_qhash_idx"
  ON "research_sessions" ("user_id", "question_hash", "created_at");
CREATE INDEX IF NOT EXISTS "research_sessions_user_topic_idx"
  ON "research_sessions" ("user_id", "topic", "created_at");

CREATE TABLE IF NOT EXISTS "cron_cursors" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE,
  "last_run_at" timestamp with time zone,
  "last_cycle_id" uuid,
  "runs" integer NOT NULL DEFAULT 0,
  "lease_until" timestamp with time zone,
  "lease_owner" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "supervision_actions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "mission_id" uuid NOT NULL,
  "attempt" integer NOT NULL DEFAULT 1,
  "decision" text NOT NULL,
  "cause" text,
  "error_summary" text,
  "target_bot_id" uuid,
  "reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "supervision_actions_user_mission_idx"
  ON "supervision_actions" ("user_id", "mission_id", "created_at");
