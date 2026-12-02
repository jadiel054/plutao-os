-- 0039 — Idempotência forte do relatório final de missão de bot.
--
-- A deduplicação "consultar e inserir" não é atômica sob concorrência: dois
-- workers podem passar pela checagem ao mesmo tempo e inserir dois relatórios.
-- Este índice único parcial garante no BANCO que cada missão tem no máximo um
-- relatório (kind = 'report' com mission_id definido). O código trata a
-- violação como sucesso idempotente (ALREADY_REPORTED) reconsultando o
-- relatório vencedor.
--
-- Aditiva e idempotente. Não altera tabelas nem migrations anteriores.
-- Aplicação manual no Neon (URL direta, nunca pooled).
--
-- PREFLIGHT OBRIGATÓRIO (dados reais podem já conter 2+ relatórios para a
-- mesma missão — produzidos antes deste índice existir; nesse caso o CREATE
-- abaixo falha com "could not create unique index", sem perder dados):
--
--   SELECT mission_id, count(*)
--   FROM bot_messages
--   WHERE kind = 'report' AND mission_id IS NOT NULL
--   GROUP BY mission_id HAVING count(*) > 1;
--
-- ESTRATÉGIA DE RECONCILIAÇÃO (determinística; decidida por HUMANO, o migration
-- NUNCA apaga silenciosamente): para cada missão conflitante, preservar o
-- relatório mais antigo (menor created_at, desempate por menor id) e revisar
-- manualmente os duplicados antes de removê-los ou reclassificá-los:
--
--   -- apenas APÓS revisão humana dos duplicados listados pelo preflight:
--   DELETE FROM bot_messages m
--   USING bot_messages keeper
--   WHERE m.kind = 'report' AND m.mission_id IS NOT NULL
--     AND keeper.kind = 'report'
--     AND keeper.mission_id = m.mission_id
--     AND (keeper.created_at, keeper.id) < (m.created_at, m.id);
--
-- Depois do preflight limpo, reexecutar o CREATE UNIQUE INDEX abaixo.

CREATE UNIQUE INDEX IF NOT EXISTS "bot_messages_report_mission_uidx"
  ON "bot_messages" ("mission_id")
  WHERE "kind" = 'report' AND "mission_id" IS NOT NULL;
