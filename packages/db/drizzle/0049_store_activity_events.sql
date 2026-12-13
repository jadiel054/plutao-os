-- Migration 0049: store_activity_events — feed de atividade do Bot Loja (F2)
--
-- Problema: durante uma rodada do Bot Loja (coleta → ranking → roteiros)
-- não havia nenhum sinal visível no sistema até a linha final em
-- `store_runs` (0048) — o Jadiel não via o bot trabalhando, só o
-- resultado depois. A F2 do executor pede o espaço do bot com o
-- computador visível "ao vivo" a custo zero: feed de atividade +
-- screenshots periódicos da página pública de busca + replay.
--
-- Decisão: uma linha por passo visível da rodada em
-- `store_activity_events`, agrupada por `run_key` (UUID gerado no início
-- da rodada em POST /api/bots/store/run): round_started,
-- niche_collected, ranking_ready, script_generated, screenshot,
-- round_finished / round_failed / round_skipped. A emissão é
-- BEST-EFFORT (ver apps/web/src/lib/bots/storeActivity.ts): falha ao
-- gravar — inclusive esta tabela ainda não existir — NUNCA derruba a
-- rodada; sem a tabela, o feed mostra "ainda não ativado"
-- (tableExists: false), mesmo padrão da 0048.
--
-- `screenshot`: JPEG em base64 da página PÚBLICA de busca (fallback por
-- navegador), nullable. Teto de 400 mil caracteres aplicado na escrita —
-- acima disso a imagem é descartada e `detail.screenshotDropped = true`
-- (o evento continua). NENHUM segredo: sem cookie, sem token, sem
-- credencial, sem página logada.
--
-- Retenção: a escrita poda (best-effort) mantendo só as últimas 12
-- `run_key`s — 3 rodadas/dia ≈ 4 dias de feed, suficiente para replay
-- sem inchar o Neon com screenshots.
--
-- Sem `user_id`: a escrita vem da rota autenticada por CRON_SECRET,
-- mesmo isolamento de `store_runs` (0048). A leitura exige login
-- (GET /api/bots/store/activity).
--
-- Aplicar no SQL Editor do Neon (padrão da casa — não migrate automático
-- em prod), POR UM AGENTE/OPERADOR AUTORIZADO. A aplicação é idempotente
-- (IF NOT EXISTS).
-- Rollback: DROP TABLE IF EXISTS store_activity_events; (o feed volta ao
-- estado "ainda não ativado"; as rodadas seguem rodando e o histórico
-- continua em store_runs).

CREATE TABLE IF NOT EXISTS "store_activity_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "run_key" text NOT NULL,
  "slot" text NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "screenshot" text,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "store_activity_events_created_at_idx"
  ON "store_activity_events" ("created_at" DESC);

CREATE INDEX IF NOT EXISTS "store_activity_events_run_key_created_at_idx"
  ON "store_activity_events" ("run_key", "created_at");
