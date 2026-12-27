-- 0002_indices_fk_redundantes (P6 da auditoria 2026-12-25, itens B2/B3)
-- Cria indices lideres de FK que faltavam e remove indices redundantes
-- que sao prefixo estrito de outro indice na mesma tabela.
-- Idempotente (IF EXISTS / IF NOT EXISTS) porque o estado fisico de
-- producao nao esta provado por read-back (risco B5 schema x producao):
-- se um indice ja existir/nao existir la, a migration nao quebra.
-- NAO aplicar sem o Jadiel nomear a migration.
DROP INDEX IF EXISTS "agent_experiences_user_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "connectors_user_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "consent_records_user_id_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "usage_counters_user_id_idx";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artemis_tasks_gate_id_idx" ON "artemis_tasks" USING btree ("gate_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversation_events_artifact_id_idx" ON "conversation_events" USING btree ("artifact_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mcp_auth_codes_user_id_idx" ON "mcp_auth_codes" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_credentials_bot_id_idx" ON "bot_credentials" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_mandates_bot_id_idx" ON "bot_mandates" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversations_project_id_idx" ON "conversations" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "guest_sessions_converted_user_id_idx" ON "guest_sessions" USING btree ("converted_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "missions_project_id_idx" ON "missions" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "password_reset_tokens_user_id_idx" ON "password_reset_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "projects_user_id_idx" ON "projects" USING btree ("user_id");