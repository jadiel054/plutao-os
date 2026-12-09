-- Migration 0046: browser_session_states — estado durável da sessão de navegador (M2, caminho gratuito)
--
-- Problema (provado em produção): o perfil do navegador do worker vive só no
-- disco do runner (`PLUTAO_BROWSER_PROFILE_DIR` sob $RUNNER_TEMP) — cada
-- execução do GitHub Actions nasce com perfil FRESCO e cookies/login NÃO
-- sobrevivem entre rodadas. O bot de loja perde a sessão de afiliado (ex.:
-- Shopee) a cada rodada e precisa re-autenticar.
--
-- Decisão: persistir o `storageState` do Playwright (cookies + localStorage)
-- no Neon, CIFRADO com AES-256-GCM (chave de `PLUTAO_BROWSER_STATE_SECRET`,
-- com fallback para a cadeia de segredos de conectores; ver
-- `apps/web/src/lib/computer/browserSessionState.ts`). Sem chave, a
-- persistência é RECUSADA (fail-closed, código visível) — cookies NUNCA vão
-- em texto claro para o banco.
--
-- Escopo: `scope` é a chave lógica do dono do estado — `store` (Bot Loja) na
-- primeira fatia; `bot:<uuid>` quando sessões de bot usarem o mesmo mecanismo.
-- A linha NUNCA é servida por rota de usuário: só código do servidor no
-- worker (rota do Bot Loja, autenticada por CRON_SECRET) lê/escreve.
--
-- Aplicar no SQL Editor do Neon (padrão da casa — não migrate automático em
-- prod), POR UM AGENTE/OPERADOR AUTORIZADO. A aplicação é idempotente
-- (IF NOT EXISTS). Sem a tabela, o executor segue funcionando (coleta em
-- páginas públicas) e apenas registra que a persistência falhou — o worker
-- NÃO quebra por falta da migration.
-- Rollback: DROP TABLE IF EXISTS browser_session_states; (o bot apenas perde
-- as sessões salvas e volta a logar do zero na próxima rodada).

CREATE TABLE IF NOT EXISTS "browser_session_states" (
  "scope" text PRIMARY KEY,
  "storage_state_encrypted" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
