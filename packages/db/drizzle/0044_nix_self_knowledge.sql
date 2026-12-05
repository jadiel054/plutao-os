-- 0044 — Nix Autônomo: autoconhecimento do repositório + ciclo de autoevolução.
--
-- Frente: o Nix precisa COMPRENDER, OPERAR e EVOLUIR o próprio Plutão OS.
-- Esta migration é ADITIVA e IDEMPOTENTE: cria apenas tabelas novas, sem
-- alterar dados ou estruturas existentes. Preflight: nenhuma tabela com
-- estes nomes deve existir (se existirem, o IF NOT EXISTS torna o re-run
-- seguro — nenhuma destruição). Rollback: DROP TABLE das duas tabelas na
-- ordem inversa (evolution_cycles antes de repo_knowledge).
--
--   ROLLBACK (se necessário, pelo mantenedor no Neon):
--     DROP TABLE IF EXISTS evolution_cycles;
--     DROP TABLE IF EXISTS repo_knowledge;
--
-- repo_knowledge — conhecimento estrutural do repositório por usuário:
--   - Uma linha por CAMINHO escaneado (unique (user_id, repo, path)).
--   - head_sha registra o commit em que o scan foi feito: o refresh é
--     INCREMENTAL — se o HEAD não mudou, nada é reescaneado.
--   - risk_tier: normal | relevant | critical — alimenta a política de
--     proteção proporcional (crítico NUNCA é auto-aprovado, nem em full).
--   - relations: importações/deps detectadas (parsing de arquivos-chave).
--   - purpose: finalidade inferida/reregistrada do arquivo ou diretório.
--
-- evolution_cycles — journal persistido do ciclo de 12 passos
-- (avaliar → pesquisar → planejar → executar → validar → registrar):
--   - status: running | succeeded | failed | superseded.
--   - step: passo corrente (1..12) para retomada sem trabalho redundante.
--   - findings/decisions/results: jsonb com dedup por hash (aplicação decide).
--   - report: relatório final consolidado (gerado do journal).
--
-- APLICAÇÃO NO NEON: responsabilidade do ChatGPT/mantenedor com a URL direta.
-- Nenhuma rota do app aplica migration.

CREATE TABLE IF NOT EXISTS "repo_knowledge" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "repo" text NOT NULL,
  "head_sha" text NOT NULL,
  "path" text NOT NULL,
  "kind" text NOT NULL,
  "module" text,
  "purpose" text,
  "risk_tier" text NOT NULL DEFAULT 'normal',
  "relations" jsonb NOT NULL DEFAULT '[]',
  "size" integer,
  "source_commit_sha" text,
  "scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "repo_knowledge_user_repo_path_uidx"
  ON "repo_knowledge" ("user_id", "repo", "path");
CREATE INDEX IF NOT EXISTS "repo_knowledge_user_repo_idx"
  ON "repo_knowledge" ("user_id", "repo");
CREATE INDEX IF NOT EXISTS "repo_knowledge_user_module_idx"
  ON "repo_knowledge" ("user_id", "module");
CREATE INDEX IF NOT EXISTS "repo_knowledge_user_risk_idx"
  ON "repo_knowledge" ("user_id", "risk_tier");

CREATE TABLE IF NOT EXISTS "evolution_cycles" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "status" text NOT NULL DEFAULT 'running',
  "step" integer NOT NULL DEFAULT 1,
  "trigger" text NOT NULL DEFAULT 'cron',
  "base_head_sha" text,
  "findings" jsonb NOT NULL DEFAULT '[]',
  "decisions" jsonb NOT NULL DEFAULT '[]',
  "results" jsonb NOT NULL DEFAULT '[]',
  "report" text,
  "mission_id" uuid,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "completed_at" timestamp with time zone
);

CREATE INDEX IF NOT EXISTS "evolution_cycles_user_status_idx"
  ON "evolution_cycles" ("user_id", "status");
CREATE INDEX IF NOT EXISTS "evolution_cycles_user_started_idx"
  ON "evolution_cycles" ("user_id", "started_at");
