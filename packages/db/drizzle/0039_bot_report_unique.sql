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

CREATE UNIQUE INDEX IF NOT EXISTS "bot_messages_report_mission_uidx"
  ON "bot_messages" ("mission_id")
  WHERE "kind" = 'report' AND "mission_id" IS NOT NULL;
