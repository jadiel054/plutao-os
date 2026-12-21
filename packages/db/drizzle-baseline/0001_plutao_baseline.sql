ALTER TABLE "cron_cursors" DROP CONSTRAINT "cron_cursors_user_id_unique";--> statement-breakpoint
ALTER TABLE "founder_waitlist" DROP CONSTRAINT "founder_waitlist_email_unique";--> statement-breakpoint
ALTER TABLE "guest_sessions" DROP CONSTRAINT "guest_sessions_token_unique";--> statement-breakpoint
ALTER TABLE "password_reset_tokens" DROP CONSTRAINT "password_reset_tokens_token_unique";--> statement-breakpoint
ALTER TABLE "runtime_jobs" DROP CONSTRAINT "runtime_jobs_execution_id_unique";--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_token_unique";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_email_unique";--> statement-breakpoint
ALTER TABLE "cron_cursors" ADD CONSTRAINT "cron_cursors_user_id_key" UNIQUE("user_id");--> statement-breakpoint
ALTER TABLE "founder_waitlist" ADD CONSTRAINT "founder_waitlist_email_key" UNIQUE("email");--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_token_key" UNIQUE("token");--> statement-breakpoint
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_token_key" UNIQUE("token");--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD CONSTRAINT "runtime_jobs_execution_id_key" UNIQUE("execution_id");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_token_key" UNIQUE("token");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_key" UNIQUE("email");