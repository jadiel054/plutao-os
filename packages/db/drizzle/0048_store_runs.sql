-- Migration 0048: store_runs — histórico das rodadas do Bot Loja (painel)
--
-- Problema: o resultado de cada rodada do Bot Loja (coletados, top 5,
-- roteiros) voltava só como JSON para o GitHub Actions (`store-run.json`
-- no artefato) — não era salvo no Neon e não existia página no sistema
-- mostrando rodadas/top 5/roteiros. O Jadiel só via os números pelo
-- resumo no chat/Instagram, nunca o conteúdo completo na interface.
--
-- Decisão: uma linha por rodada em `store_runs`, gravada pelo servidor ao
-- fim de `POST /api/bots/store/run` (toda rodada — agendada 9h/14h/19h ou
-- manual — fica registrada). Rodadas que FALHAM também são registradas
-- (`ok = false` + `error`): 412 de pré-condições e 500 de modelo são
-- exatamente o que o painel precisa mostrar para acompanhar tudo.
-- Falha ao persistir NÃO derruba a rodada (best-effort, log e segue —
-- mesmo padrão das sessões de terminal da 0047); sem a tabela, a rodada
-- roda normal e o painel mostra o estado "ainda não ativado".
--
-- Conteúdo: só dados públicos de listings (título, preço, vendidos, nota,
-- link) + roteiros gerados + diagnósticos de coleta resumidos. NENHUM
-- segredo: sem cookie, sem token, sem credencial (o `browser_session`
-- guarda só os booleanos restored/persisted e códigos de erro).
--
-- Sem `user_id`: a rota da rodada é autenticada por CRON_SECRET (sem
-- usuário), mesmo isolamento documentado de `browser_session_states`
-- (0046). A leitura do painel exige login (`GET /api/bots/store/runs`).
--
-- Ações do painel (o painel não é só leitura):
--  - `item_status`: status operável por produto do top 5, chaveado por
--    URL do produto (ou título, quando a coleta não trouxe URL):
--    { "<url>": { chosen, affiliateLink, videoPosted, scriptUsed } }.
--    Mora em jsonb na própria rodada porque o `ranked` já é um snapshot
--    jsonb imutável e há um único operador — tabela própria com FK só
--    pagaria com consulta entre rodadas em escala, que não é o caso
--    (3 rodadas/dia). O status pertence ao item DAQUELA rodada; se o
--    produto reaparecer amanhã, o status não carrega sozinho (follow-up).
--  - `store_run_requests`: pedidos de rodada manual feitos no painel.
--    Com token de disparo configurado no app, o pedido vira
--    workflow_dispatch imediato no browser-worker (status `dispatched`);
--    sem token, fica `pending` e o worker consome na próxima execução
--    (roda o slot pedido logo após a rodada agendada). Nunca finge que
--    disparou: o painel mostra o modo real.
--
-- Aplicar no SQL Editor do Neon (padrão da casa — não migrate automático
-- em prod), POR UM AGENTE/OPERADOR AUTORIZADO. A aplicação é idempotente
-- (IF NOT EXISTS).
-- Rollback: DROP TABLE IF EXISTS store_runs; (o painel volta ao estado
-- "ainda não ativado"; as rodadas seguem rodando e o resultado continua
-- no artefato do GitHub Actions).

CREATE TABLE IF NOT EXISTS "store_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "slot" text NOT NULL,
  "ok" boolean NOT NULL,
  "error" text,
  "collected" integer DEFAULT 0 NOT NULL,
  "ranked" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "scripts" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "script_failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "dropped" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "tokens_used" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "calls_made" integer DEFAULT 0 NOT NULL,
  "fell_back" boolean DEFAULT false NOT NULL,
  "budget_exhausted" boolean DEFAULT false NOT NULL,
  "note" text,
  "diagnostics" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "browser_session" jsonb,
  "item_status" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "store_runs_created_at_idx"
  ON "store_runs" ("created_at" DESC);

CREATE TABLE IF NOT EXISTS "store_run_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "slot" text NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "consumed_at" timestamptz
);

CREATE INDEX IF NOT EXISTS "store_run_requests_status_idx"
  ON "store_run_requests" ("status", "created_at");
