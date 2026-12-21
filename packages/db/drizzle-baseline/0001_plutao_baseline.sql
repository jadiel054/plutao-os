DROP INDEX "computer_sessions_single_generic_live_uidx";--> statement-breakpoint
DROP INDEX "conversations_user_updated_idx";--> statement-breakpoint
DROP INDEX "store_activity_events_created_at_idx";--> statement-breakpoint
DROP INDEX "store_conversion_entries_period_end_idx";--> statement-breakpoint
DROP INDEX "store_publications_published_at_idx";--> statement-breakpoint
DROP INDEX "store_runs_created_at_idx";--> statement-breakpoint
DROP INDEX "store_videos_created_at_idx";--> statement-breakpoint
ALTER TABLE "mcp_oauth_registration_limits" DROP CONSTRAINT "mcp_oauth_registration_limits_ip_hash_window_start_pk";--> statement-breakpoint
ALTER TABLE "mcp_oauth_registration_limits" ADD CONSTRAINT "mcp_oauth_registration_limits_pkey" PRIMARY KEY("ip_hash","window_start");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_sessions_single_generic_live_uidx" ON "computer_sessions" USING btree ((1)) WHERE "closed_at" IS NULL AND "bot_id" IS NULL;--> statement-breakpoint
CREATE INDEX "conversations_user_updated_idx" ON "conversations" USING btree ("user_id","updated_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "store_activity_events_created_at_idx" ON "store_activity_events" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "store_conversion_entries_period_end_idx" ON "store_conversion_entries" USING btree ("period_end" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "store_publications_published_at_idx" ON "store_publications" USING btree ("published_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "store_runs_created_at_idx" ON "store_runs" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "store_videos_created_at_idx" ON "store_videos" USING btree ("created_at" DESC NULLS FIRST);