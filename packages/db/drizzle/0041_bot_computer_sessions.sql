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
-- ORDEM DE CRIAÇÃO (sem janela de concorrência):
--   O índice global antigo SÓ é removido DEPOIS de os dois novos índices
--   únicos parciais existirem. Durante toda a transição há sempre pelo
--   menos um índice único ativo protegendo as reservas — duas instâncias
--   Vercel nunca conseguem reservar sessões simultâneas sem gate. Os novos
--   índices podem ser criados com o antigo ainda no lugar: no momento da
--   criação todas as linhas vivas têm bot_id NULL (coluna recém-adicionada)
--   e o gate global garante no máximo 1 linha viva — nenhum dos dois novos
--   índices entra em conflito com dados existentes.
--   1. ADD COLUMN bot_id
--   2. CREATE INDEX computer_sessions_bot_idx (consulta)
--   3. CREATE UNIQUE INDEX genérico (bot_id IS NULL)
--   4. CREATE UNIQUE INDEX bot_live (user_id, bot_id)
--   5. CREATE TRIGGER de política de exclusão de bot
--   6. DROP INDEX computer_sessions_single_live_uidx (por último)
--
-- POLÍTICA DE EXCLUSÃO/DESVÍNCULO DE BOT (FK ON DELETE SET NULL + trigger):
--   A FK é `ON DELETE SET NULL` para preservar o HISTÓRICO de sessões
--   (fechadas ou não) quando o bot é removido fisicamente do banco. Sem
--   proteção adicional, o SET NULL sobre uma SESSÃO VIVA a transformaria em
--   sessão genérica ativa — podendo colidir com o índice único genérico
--   (falharia a própria exclusão do bot com 23505) ou deixar uma sessão
--   "fantasma" genérica em execução. O trigger
--   `computer_sessions_close_on_bot_unlink` fecha a sessão ANTES de o valor
--   NULL ser gravado (BEFORE UPDATE OF bot_id; o ON DELETE SET NULL é
--   implementado pelo PostgreSQL como UPDATE nas linhas filhas): a linha
--   viva vira `status='expired'`, `closed_at=now()`, com o motivo registrado
--   em `error`. Resultado: nenhum órfão vivo, nenhum conflito genérico,
--   histórico 100% preservado e consultável. O arquivamento lógico pela API
--   (isArchived) não toca em bot_id; a rota de bots encerra a sessão viva do
--   bot no momento do arquivamento (fail-safe na aplicação).
--
-- Aditivo; a única remoção é o ÍNDICE global (não dado). Não altera
-- migrations anteriores. Aplicação manual no Neon (URL direta, nunca pooled).
-- Ordem: 0037 → 0038 → 0039 → 0040 → 0041.
--
-- PREFLIGHT OBRIGATÓRIO (antes de iniciar): verificar que não há linhas
-- vivas anômalas. Hoje isso não deve acontecer (o índice global atual
-- garante no máximo 1 linha viva na instalação), mas o preflight é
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
-- ROLLBACK (reverte a política para o gate global da 0031; sessões vivas de
-- bots distintos passam a violar o gate global novamente — feche-as antes
-- do rollback. O trigger é removido primeiro: com o índice bot_live ausente,
-- um SET NULL durante o DROP COLUMN não teria gate):
--   DROP TRIGGER IF EXISTS computer_sessions_close_on_bot_unlink
--     ON computer_sessions;
--   DROP FUNCTION IF EXISTS close_bot_session_on_unlink();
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
--   (bot_id NULL) → 23505; DELETE do bot com sessão viva → a sessão viva é
--   fechada como 'expired' (bot_id NULL, closed_at NOT NULL) e a exclusão do
--   bot NÃO falha por conflito com o índice genérico.

ALTER TABLE "computer_sessions"
  ADD COLUMN IF NOT EXISTS "bot_id" uuid REFERENCES "agents"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "computer_sessions_bot_idx"
  ON "computer_sessions" ("bot_id", "user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "computer_sessions_single_generic_live_uidx"
  ON "computer_sessions" ((1))
  WHERE "closed_at" IS NULL AND "bot_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "computer_sessions_bot_live_uidx"
  ON "computer_sessions" ("user_id", "bot_id")
  WHERE "closed_at" IS NULL AND "bot_id" IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION close_bot_session_on_unlink() RETURNS trigger AS $$
BEGIN
  -- O desvínculo do bot (FK ON DELETE SET NULL) NÃO pode transformar uma
  -- sessão VIVA em sessão genérica ativa: fecha a sessão antes de o NULL
  -- ser gravado, preservando o histórico e evitando colisão com o índice
  -- único genérico (que recusaria a própria exclusão do bot com 23505).
  IF OLD.bot_id IS NOT NULL AND NEW.bot_id IS NULL AND NEW.closed_at IS NULL THEN
    NEW.status := 'expired';
    NEW.closed_at := now();
    NEW.error := COALESCE(NEW.error, 'bot desvinculado/removido: sessão encerrada automaticamente');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS computer_sessions_close_on_bot_unlink ON "computer_sessions";
--> statement-breakpoint
CREATE TRIGGER computer_sessions_close_on_bot_unlink
  BEFORE UPDATE OF bot_id ON "computer_sessions"
  FOR EACH ROW EXECUTE FUNCTION close_bot_session_on_unlink();
--> statement-breakpoint
-- POR ÚLTIMO: remove o gate global da 0031 — os dois novos índices únicos
-- (e o trigger) já estão ativos; nenhuma janela sem proteção de exclusividade.
DROP INDEX IF EXISTS "computer_sessions_single_live_uidx";
