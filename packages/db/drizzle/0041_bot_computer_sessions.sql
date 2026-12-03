-- 0041 — Escritório Digital: computador independente por bot.
--
-- Causa estrutural corrigida: o gate da 0031
--   `computer_sessions_single_live_uidx ON ((1)) WHERE closed_at IS NULL`
-- impedia UMA sessão viva em TODA a instalação — dois bots do mesmo
-- usuário nunca podiam trabalhar em paralelo.
--
-- Nova política de exclusividade, garantida no POSTGRESQL (índices parciais
-- únicos, não em "if" no TypeScript):
--   - Sessões de BOT (`bot_id IS NOT NULL`): no máximo UMA sessão viva por
--     (user_id, bot_id) — bots diferentes do mesmo usuário (e usuários
--     diferentes) podem ter sessões simultâneas. INSERT/UPDATE concorrente
--     de outra instância Vercel quebra com 23505.
--   - Sessões GENÉRICAS (`bot_id IS NULL`): política anterior PRESERVADA —
--     no máximo UMA sessão viva genérica por instalação. Um computador
--     genérico do Navegador NUNCA bloqueia a equipe de bots (e vice-versa):
--     os dois índices são mutuamente exclusivos por predicado.
--   - Histórico permanece consultável (linhas fechadas não participam de
--     nenhum dos dois índices).
--
-- Aditiva; a única remoção é o ÍNDICE global (não dado). Não altera
-- migrations anteriores. Aplicação manual no Neon (URL direta, nunca pooled).
-- Ordem: 0037 → 0038 → 0039 → 0040 → 0041.
--
-- PREFLIGHT OBRIGATÓRIO (antes do DROP do índice antigo): verificar que não
-- há linhas vivas anômalas. Hoje isso não deve acontecer (o índice global
-- atual garante no máximo 1 linha viva na instalação), mas o preflight é
-- defensivo — se retornar linhas, NÃO aplique o swap sem revisão humana:
--
--   SELECT id, user_id, conversation_id, status, created_at
--   FROM computer_sessions WHERE closed_at IS NULL;
--
-- ESTRATÉGIA DE RECONCILIAÇÃO (determinística, só APÓS revisão humana): se
-- houver mais de uma linha viva (impossível sob o índice atual, mas
-- defensivo), preservar a mais recente (maior created_at, desempate por
-- maior id) e fechar as demais como 'expired' com o consumo contabilizado:
--
--   UPDATE computer_sessions s
--   SET status = 'expired', closed_at = now(),
--       units_used = GREATEST(units_used,
--         CEIL(EXTRACT(EPOCH FROM (now() - s.created_at)) / 30)::int)
--   WHERE s.closed_at IS NULL AND s.id <> (
--     SELECT id FROM computer_sessions p
--     WHERE p.closed_at IS NULL
--     ORDER BY p.created_at DESC, p.id DESC LIMIT 1
--   );
--
-- ROLLBACK (reverte a política para o gate global da 0031; a coluna bot_id
-- permanece (nula) e não quebra nada; sessões vivas de bots distintos
-- passam a violar o gate global novamente — feche-as antes do rollback):
--   DROP INDEX IF EXISTS computer_sessions_bot_live_uidx;
--   DROP INDEX IF EXISTS computer_sessions_single_generic_live_uidx;
--   DROP INDEX IF EXISTS computer_sessions_bot_idx;
--   CREATE UNIQUE INDEX computer_sessions_single_live_uidx
--     ON computer_sessions ((1)) WHERE closed_at IS NULL;
--   ALTER TABLE computer_sessions DROP COLUMN IF EXISTS bot_id;
--
-- VERIFICAÇÃO APÓS APLICAÇÃO:
--   INSERT de 2 sessões vivas com bot_id distintos do mesmo user_id → ambas
--   OK; 2ª sessão viva do MESMO bot → 23505; 2ª sessão viva genérica
--   (bot_id NULL) → 23505.

ALTER TABLE "computer_sessions"
  ADD COLUMN IF NOT EXISTS "bot_id" uuid REFERENCES "agents"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "computer_sessions_bot_idx"
  ON "computer_sessions" ("bot_id", "user_id");
--> statement-breakpoint
DROP INDEX IF EXISTS "computer_sessions_single_live_uidx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "computer_sessions_single_generic_live_uidx"
  ON "computer_sessions" ((1))
  WHERE "closed_at" IS NULL AND "bot_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "computer_sessions_bot_live_uidx"
  ON "computer_sessions" ("user_id", "bot_id")
  WHERE "closed_at" IS NULL AND "bot_id" IS NOT NULL;
