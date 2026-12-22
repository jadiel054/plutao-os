CREATE TABLE "artemis_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"mission_id" uuid,
	"execution_id" uuid,
	"node_id" text,
	"executor" text DEFAULT 'artemis' NOT NULL,
	"nonce" text NOT NULL,
	"prompt" text NOT NULL,
	"device_serial" text NOT NULL,
	"profile" text DEFAULT 'flash' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"github_run_id" text,
	"github_run_attempt" integer,
	"gate_id" uuid,
	"trace_url" text,
	"summary" text,
	"error" text,
	"cancel_reason" text,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artemis_tasks_status_check" CHECK ("artemis_tasks"."status" IN ('pending', 'running', 'done', 'failed', 'timeout', 'cancelled')),
	CONSTRAINT "artemis_tasks_executor_check" CHECK ("artemis_tasks"."executor" IN ('artemis', 'maestro', 'appium', 'playwright', 'androidworld'))
);
--> statement-breakpoint
CREATE TABLE "conversation_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"source" text DEFAULT 'runtime' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"preview" text DEFAULT '' NOT NULL,
	"artifact_id" uuid,
	"visibility" text DEFAULT 'llm' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_events_conversation_id_seq_uidx" UNIQUE("conversation_id","seq")
);
--> statement-breakpoint
CREATE TABLE "event_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"content" text NOT NULL,
	"char_count" integer NOT NULL,
	"content_type" text DEFAULT 'text/plain' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "write_gates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"mission_id" uuid,
	"execution_id" uuid,
	"provider" text NOT NULL,
	"capability" text NOT NULL,
	"target" text NOT NULL,
	"summary" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload_hash" text,
	"content_preview" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"decision" text,
	"result" jsonb,
	"error" text,
	"decided_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"consumed_by" text,
	"executed_at" timestamp with time zone,
	"expires_at" timestamp with time zone DEFAULT now() + interval '15 minutes' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_auth_codes" (
	"jti" text PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"scope" text DEFAULT 'mcp:read' NOT NULL,
	"code_challenge" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_oauth_clients" (
	"client_id" text PRIMARY KEY NOT NULL,
	"client_name" text,
	"redirect_uris" text[] NOT NULL,
	"grant_types" text[] NOT NULL,
	"response_types" text[] NOT NULL,
	"token_endpoint_auth_method" text DEFAULT 'none' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_oauth_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"scope" text DEFAULT 'mcp:read' NOT NULL,
	"write_consented_at" timestamp with time zone,
	"refresh_token_hash" text,
	"refresh_expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_oauth_registration_limits" (
	"ip_hash" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "mcp_oauth_registration_limits_pkey" PRIMARY KEY("ip_hash","window_start"),
	CONSTRAINT "mcp_oauth_registration_limits_attempts_check" CHECK ("mcp_oauth_registration_limits"."attempts" > 0)
);
--> statement-breakpoint
CREATE TABLE "rate_limit_buckets" (
	"key" text PRIMARY KEY NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"epoch" integer NOT NULL,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"actor" text DEFAULT 'harness' NOT NULL,
	"correlation_id" text,
	"idempotency_key" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_events_type_check" CHECK ("run_events"."type" IN ('plan_updated','thought','tool_started','tool_finished','observation','gate_opened','gate_resolved','gate_cancelled','takeover_started','takeover_ended','message_queued','message_delivered','run_completed','run_failed','run_stopped','run_superseded')),
	CONSTRAINT "run_events_actor_check" CHECK ("run_events"."actor" IN ('model','harness','user','tool'))
);
--> statement-breakpoint
CREATE TABLE "gates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"epoch" integer NOT NULL,
	"kind" text NOT NULL,
	"platform" text,
	"origin" text,
	"account_label" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gates_kind_check" CHECK ("gates"."kind" IN ('login_password','login_code','manual_login','approval','challenge')),
	CONSTRAINT "gates_status_check" CHECK ("gates"."status" IN ('pending','resolved','expired','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"bot_id" uuid,
	"conversation_id" uuid,
	"objective" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"epoch" integer DEFAULT 1 NOT NULL,
	"created_by" text DEFAULT 'harness' NOT NULL,
	"supersedes_run_id" uuid,
	"dod" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"budget" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "runs_status_check" CHECK ("runs"."status" IN ('queued','running','waiting_user','takeover','waiting_approval','completed','failed','stopped','superseded')),
	CONSTRAINT "runs_epoch_check" CHECK ("runs"."epoch" >= 1)
);
--> statement-breakpoint
CREATE TABLE "agent_experiences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"kind" text NOT NULL,
	"method" text NOT NULL,
	"cause" text,
	"obstacle_kind" text,
	"failed_method" text,
	"alternatives" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"limitations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"useful_for" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"requirements" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mission_id" uuid,
	"conversation_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agentic_capability_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"inventory" jsonb NOT NULL,
	"diff_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"identity" text,
	"personality" text,
	"kind" text DEFAULT 'primary' NOT NULL,
	"description" text,
	"avatar" text,
	"avatar_url" text,
	"handle" text,
	"autonomy_level" text DEFAULT 'standard' NOT NULL,
	"instructions" text,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"knowledge" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"model" text,
	"memory_enabled" boolean DEFAULT true NOT NULL,
	"welcome_message" text,
	"is_favorite" boolean DEFAULT false NOT NULL,
	"is_archived" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"lifecycle_generation" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"mission_id" uuid,
	"name" text NOT NULL,
	"type" text DEFAULT 'text/plain' NOT NULL,
	"size" integer NOT NULL,
	"content" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backup_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"stripe_event_id" text NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_events_stripe_event_id_key" UNIQUE("stripe_event_id")
);
--> statement-breakpoint
CREATE TABLE "bot_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"site" text NOT NULL,
	"label" text NOT NULL,
	"username_masked" text,
	"purpose" text DEFAULT 'generic' NOT NULL,
	"secret_encrypted" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"kind" text NOT NULL,
	"mime_type" text,
	"size_bytes" integer DEFAULT 0 NOT NULL,
	"extracted_text" text NOT NULL,
	"extracted_chars" integer DEFAULT 0 NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_mandates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"constraints" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"granted_by" text DEFAULT 'jadiel' NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"content" text NOT NULL,
	"kind" text DEFAULT 'confirmed' NOT NULL,
	"source" text DEFAULT 'user' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"mission_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"sender_kind" text NOT NULL,
	"sender_id" uuid,
	"sender_label" text,
	"recipient_kind" text NOT NULL,
	"recipient_id" uuid,
	"recipient_label" text,
	"kind" text DEFAULT 'message' NOT NULL,
	"subject" text,
	"body" text NOT NULL,
	"mission_id" uuid,
	"task_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"processing_mission_id" uuid,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_skills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"skill_slug" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_workspace_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"path" text NOT NULL,
	"content" text NOT NULL,
	"mime" text DEFAULT 'text/plain' NOT NULL,
	"size" integer NOT NULL,
	"source" text DEFAULT 'user' NOT NULL,
	"mission_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "browser_session_states" (
	"scope" text PRIMARY KEY NOT NULL,
	"storage_state_encrypted" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "computer_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"conversation_id" text NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"controller" text DEFAULT 'agent' NOT NULL,
	"controller_changed_at" timestamp with time zone,
	"human_action_until" timestamp with time zone,
	"human_action_token" text,
	"provider" text NOT NULL,
	"lease_expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"units_used" integer DEFAULT 0 NOT NULL,
	"channel_instance" text,
	"channel_expires_at" timestamp with time zone,
	"billing_month" text NOT NULL,
	"error" text,
	"bot_id" uuid,
	"authorized_generation" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "connectors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"status" text DEFAULT 'disconnected' NOT NULL,
	"server_url" text,
	"account_login" text,
	"account_label" text,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"access_token_enc" text,
	"refresh_token_enc" text,
	"token_expires_at" timestamp with time zone,
	"oauth_state" text,
	"last_error" text,
	"connected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "consent_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"policy_version" text NOT NULL,
	"granted" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text DEFAULT 'Nova conversa' NOT NULL,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"project_id" uuid,
	"bot_id" uuid,
	"share_token" text,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "conversations_share_token_key" UNIQUE("share_token")
);
--> statement-breakpoint
CREATE TABLE "cron_cursors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_cycle_id" uuid,
	"runs" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"lease_owner" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cron_cursors_user_id_key" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "custom_mcp_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"transport" text DEFAULT 'unknown' NOT NULL,
	"secret_encrypted" text,
	"oauth_issuer" text,
	"oauth_authorization_endpoint" text,
	"oauth_token_endpoint" text,
	"oauth_revocation_endpoint" text,
	"oauth_registration_endpoint" text,
	"oauth_resource" text,
	"oauth_scope" text,
	"oauth_client_id" text,
	"oauth_client_secret_encrypted" text,
	"oauth_token_auth_method" text,
	"oauth_access_token_encrypted" text,
	"oauth_refresh_token_encrypted" text,
	"oauth_token_expires_at" timestamp with time zone,
	"oauth_pending_state_hash" text,
	"oauth_code_verifier_encrypted" text,
	"oauth_pending_expires_at" timestamp with time zone,
	"state" text DEFAULT 'untested' NOT NULL,
	"tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_error" text,
	"last_tested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"purpose" text NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"request_ip_hash" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evolution_cycles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"step" integer DEFAULT 1 NOT NULL,
	"trigger" text DEFAULT 'cron' NOT NULL,
	"base_head_sha" text,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"report" text,
	"mission_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mission_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"current_task_id" uuid,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"checkpoint" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checkpoint_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "founder_waitlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "founder_waitlist_email_key" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "guest_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token" text NOT NULL,
	"user_id" uuid NOT NULL,
	"ip" text,
	"user_agent" text,
	"message_count" integer DEFAULT 0 NOT NULL,
	"first_message_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"converted_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_sessions_token_key" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "magic_link_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "magic_link_tokens_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "missions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid,
	"objective" text NOT NULL,
	"context" text,
	"constraints" text,
	"plan" jsonb,
	"graph_version" integer,
	"mission_graph" jsonb,
	"definition_of_done" text,
	"current_state" text DEFAULT 'CREATED' NOT NULL,
	"completed_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pending_steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"idempotency_key" text,
	"creation_source" text DEFAULT 'cockpit' NOT NULL,
	"bot_id" uuid,
	"parent_mission_id" uuid,
	"delegation_role" text,
	"conversation_id" uuid,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"share_token" text,
	"status" text DEFAULT 'CREATED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_catalog" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"author" text NOT NULL,
	"license" text,
	"approx_size_bytes" bigint NOT NULL,
	"pipeline_tag" text,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_url" text NOT NULL,
	"download_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "password_reset_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_reset_tokens_token_key" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repo_analysis" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"repo" text NOT NULL,
	"head_sha" text NOT NULL,
	"path" text NOT NULL,
	"blob_sha" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"analysis_kind" text DEFAULT 'content' NOT NULL,
	"summary" text,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"relations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"bytes" integer,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"analyzed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repo_knowledge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"repo" text NOT NULL,
	"head_sha" text NOT NULL,
	"path" text NOT NULL,
	"kind" text NOT NULL,
	"module" text,
	"purpose" text,
	"risk_tier" text DEFAULT 'normal' NOT NULL,
	"relations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"size" integer,
	"source_commit_sha" text,
	"scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repo_scan_state" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"repo" text NOT NULL,
	"last_head_sha" text,
	"cursor_path" text,
	"coverage_total" integer DEFAULT 0 NOT NULL,
	"coverage_analyzed" integer DEFAULT 0 NOT NULL,
	"coverage_partial" integer DEFAULT 0 NOT NULL,
	"coverage_unsupported" integer DEFAULT 0 NOT NULL,
	"coverage_skipped" integer DEFAULT 0 NOT NULL,
	"coverage_failed" integer DEFAULT 0 NOT NULL,
	"last_full_scan_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"question_hash" text NOT NULL,
	"question" text NOT NULL,
	"topic" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"alternatives" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"conclusions" text,
	"previous_session_id" uuid,
	"changed_since_last" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "risk_acceptances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"model_ref" text NOT NULL,
	"reason_shown" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "runtime_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"mission_id" uuid,
	"execution_id" uuid,
	"kind" text DEFAULT 'mission_execution' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"lock_token" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "runtime_jobs_execution_id_key" UNIQUE("execution_id")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_agent" text,
	"ip" text,
	CONSTRAINT "sessions_token_key" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "store_activity_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_key" text NOT NULL,
	"slot" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"screenshot" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_conversion_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tag" text NOT NULL,
	"channel" text DEFAULT 'geral' NOT NULL,
	"period_start" text NOT NULL,
	"period_end" text NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"orders" integer DEFAULT 0 NOT NULL,
	"commission_cents" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"video_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"state" text DEFAULT 'publishing' NOT NULL,
	"account_id" text,
	"container_id" text,
	"media_id" text,
	"permalink" text,
	"gate_id" uuid,
	"mandate_id" uuid,
	"error" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_run_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slot" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"consumed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "store_runs" (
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
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"slot" text NOT NULL,
	"product_title" text NOT NULL,
	"product_url" text,
	"image_url" text,
	"affiliate_link" text NOT NULL,
	"tag" text DEFAULT '' NOT NULL,
	"seller_name" text,
	"price_cents" integer NOT NULL,
	"previous_price_cents" integer,
	"discount_percent" integer,
	"installments" jsonb,
	"script" text DEFAULT '' NOT NULL,
	"caption" text,
	"state" text DEFAULT 'pending' NOT NULL,
	"engine" text,
	"voice" text,
	"video_url" text,
	"render_ms" integer,
	"duration_sec" integer,
	"size_bytes" bigint,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supervision_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"mission_id" uuid NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"decision" text NOT NULL,
	"cause" text,
	"error_summary" text,
	"target_bot_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mission_id" uuid NOT NULL,
	"parent_task_id" uuid,
	"title" text NOT NULL,
	"description" text,
	"graph_node_id" text,
	"status" text DEFAULT 'CREATED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "terminal_sessions" (
	"scope" text PRIMARY KEY NOT NULL,
	"state_encrypted" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "totp_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"secret_enc" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "totp_secrets_user_id_key" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "usage_counters" (
	"user_id" uuid NOT NULL,
	"day" text NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL,
	"premium_messages" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"avatar_url" text,
	"avatar_source" text,
	"password_hash" text,
	"plan" text DEFAULT 'free' NOT NULL,
	"plan_locked" boolean DEFAULT false NOT NULL,
	"preferred_model" text,
	"is_guest" boolean DEFAULT false NOT NULL,
	"email_verified_at" timestamp with time zone,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"preferences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_key" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "artemis_tasks" ADD CONSTRAINT "artemis_tasks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artemis_tasks" ADD CONSTRAINT "artemis_tasks_mission_id_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artemis_tasks" ADD CONSTRAINT "artemis_tasks_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artemis_tasks" ADD CONSTRAINT "artemis_tasks_gate_id_write_gates_id_fk" FOREIGN KEY ("gate_id") REFERENCES "public"."write_gates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_events" ADD CONSTRAINT "conversation_events_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_events" ADD CONSTRAINT "conversation_events_artifact_id_event_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."event_artifacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_artifacts" ADD CONSTRAINT "event_artifacts_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_gates" ADD CONSTRAINT "write_gates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "write_gates" ADD CONSTRAINT "write_gates_mission_id_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_auth_codes" ADD CONSTRAINT "mcp_auth_codes_grant_id_mcp_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."mcp_oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_auth_codes" ADD CONSTRAINT "mcp_auth_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_oauth_grants" ADD CONSTRAINT "mcp_oauth_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_events" ADD CONSTRAINT "run_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gates" ADD CONSTRAINT "gates_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_supersedes_run_id_runs_id_fk" FOREIGN KEY ("supersedes_run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_experiences" ADD CONSTRAINT "agent_experiences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agentic_capability_snapshots" ADD CONSTRAINT "agentic_capability_snapshots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_mission_id_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "backup_codes" ADD CONSTRAINT "backup_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_credentials" ADD CONSTRAINT "bot_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_credentials" ADD CONSTRAINT "bot_credentials_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_files" ADD CONSTRAINT "bot_files_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_files" ADD CONSTRAINT "bot_files_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_mandates" ADD CONSTRAINT "bot_mandates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_mandates" ADD CONSTRAINT "bot_mandates_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_memories" ADD CONSTRAINT "bot_memories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_memories" ADD CONSTRAINT "bot_memories_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_messages" ADD CONSTRAINT "bot_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_messages" ADD CONSTRAINT "bot_messages_sender_id_agents_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_messages" ADD CONSTRAINT "bot_messages_recipient_id_agents_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_messages" ADD CONSTRAINT "bot_messages_processing_mission_id_missions_id_fk" FOREIGN KEY ("processing_mission_id") REFERENCES "public"."missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_skills" ADD CONSTRAINT "bot_skills_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_skills" ADD CONSTRAINT "bot_skills_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_workspace_files" ADD CONSTRAINT "bot_workspace_files_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bot_workspace_files" ADD CONSTRAINT "bot_workspace_files_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "computer_sessions" ADD CONSTRAINT "computer_sessions_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cron_cursors" ADD CONSTRAINT "cron_cursors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_mcp_servers" ADD CONSTRAINT "custom_mcp_servers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evolution_cycles" ADD CONSTRAINT "evolution_cycles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_mission_id_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "executions" ADD CONSTRAINT "executions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_converted_user_id_users_id_fk" FOREIGN KEY ("converted_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_parent_mission_id_missions_id_fk" FOREIGN KEY ("parent_mission_id") REFERENCES "public"."missions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "missions" ADD CONSTRAINT "missions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_analysis" ADD CONSTRAINT "repo_analysis_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_knowledge" ADD CONSTRAINT "repo_knowledge_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_scan_state" ADD CONSTRAINT "repo_scan_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_sessions" ADD CONSTRAINT "research_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_acceptances" ADD CONSTRAINT "risk_acceptances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD CONSTRAINT "runtime_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD CONSTRAINT "runtime_jobs_mission_id_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runtime_jobs" ADD CONSTRAINT "runtime_jobs_execution_id_executions_id_fk" FOREIGN KEY ("execution_id") REFERENCES "public"."executions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_publications" ADD CONSTRAINT "store_publications_video_id_store_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."store_videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_videos" ADD CONSTRAINT "store_videos_run_id_store_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."store_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supervision_actions" ADD CONSTRAINT "supervision_actions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_mission_id_missions_id_fk" FOREIGN KEY ("mission_id") REFERENCES "public"."missions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "totp_secrets" ADD CONSTRAINT "totp_secrets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "artemis_tasks_nonce_uidx" ON "artemis_tasks" USING btree ("nonce");--> statement-breakpoint
CREATE INDEX "artemis_tasks_user_id_idx" ON "artemis_tasks" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "artemis_tasks_mission_id_idx" ON "artemis_tasks" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "artemis_tasks_execution_id_idx" ON "artemis_tasks" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "artemis_tasks_status_idx" ON "artemis_tasks" USING btree ("status");--> statement-breakpoint
CREATE INDEX "artemis_tasks_device_status_idx" ON "artemis_tasks" USING btree ("device_serial","status");--> statement-breakpoint
CREATE INDEX "artemis_tasks_executor_status_idx" ON "artemis_tasks" USING btree ("executor","status");--> statement-breakpoint
CREATE INDEX "conversation_events_conversation_created_idx" ON "conversation_events" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "conversation_events_conversation_seq_idx" ON "conversation_events" USING btree ("conversation_id","seq");--> statement-breakpoint
CREATE INDEX "event_artifacts_conversation_id_idx" ON "event_artifacts" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "write_gates_user_id_idx" ON "write_gates" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "write_gates_mission_id_idx" ON "write_gates" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "write_gates_status_idx" ON "write_gates" USING btree ("status");--> statement-breakpoint
CREATE INDEX "write_gates_user_status_idx" ON "write_gates" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "write_gates_status_consumed_idx" ON "write_gates" USING btree ("status","consumed_at");--> statement-breakpoint
CREATE INDEX "write_gates_status_expires_idx" ON "write_gates" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "mcp_auth_codes_grant_id_idx" ON "mcp_auth_codes" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "mcp_auth_codes_expires_at_idx" ON "mcp_auth_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "mcp_oauth_clients_created_at_idx" ON "mcp_oauth_clients" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "mcp_oauth_grants_user_id_idx" ON "mcp_oauth_grants" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "mcp_oauth_grants_client_id_idx" ON "mcp_oauth_grants" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "mcp_oauth_grants_refresh_hash_idx" ON "mcp_oauth_grants" USING btree ("refresh_token_hash") WHERE refresh_token_hash IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mcp_oauth_registration_limits_window_start_idx" ON "mcp_oauth_registration_limits" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "rate_limit_buckets_updated_idx" ON "rate_limit_buckets" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "run_events_run_seq_uidx" ON "run_events" USING btree ("run_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "run_events_run_idempotency_uidx" ON "run_events" USING btree ("run_id","idempotency_key") WHERE "idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "run_events_run_created_idx" ON "run_events" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gates_run_pending_uidx" ON "gates" USING btree ("run_id") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "gates_run_created_idx" ON "gates" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE INDEX "gates_status_expires_idx" ON "gates" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "runs_user_created_idx" ON "runs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_conversation_created_idx" ON "runs" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_bot_created_idx" ON "runs" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_status_idx" ON "runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "runs_supersedes_idx" ON "runs" USING btree ("supersedes_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_conversation_active_uidx" ON "runs" USING btree ("conversation_id") WHERE "conversation_id" IS NOT NULL AND "status" NOT IN ('completed','failed','stopped','superseded');--> statement-breakpoint
CREATE INDEX "agent_experiences_user_subject_idx" ON "agent_experiences" USING btree ("user_id","subject");--> statement-breakpoint
CREATE INDEX "agent_experiences_user_id_idx" ON "agent_experiences" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agentic_capability_snapshots_user_created_idx" ON "agentic_capability_snapshots" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "agents_user_kind_idx" ON "agents" USING btree ("user_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_user_handle_uidx" ON "agents" USING btree ("user_id","handle");--> statement-breakpoint
CREATE INDEX "artifacts_user_id_idx" ON "artifacts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "artifacts_mission_id_idx" ON "artifacts" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "audit_events_user_id_idx" ON "audit_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "audit_events_type_idx" ON "audit_events" USING btree ("type");--> statement-breakpoint
CREATE INDEX "backup_codes_user_id_idx" ON "backup_codes" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "bot_credentials_user_bot_idx" ON "bot_credentials" USING btree ("user_id","bot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_credentials_user_bot_purpose_uidx" ON "bot_credentials" USING btree ("user_id","bot_id","purpose") WHERE "purpose" <> 'generic';--> statement-breakpoint
CREATE INDEX "bot_files_bot_created_idx" ON "bot_files" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_files_user_id_idx" ON "bot_files" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "bot_mandates_user_bot_idx" ON "bot_mandates" USING btree ("user_id","bot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_mandates_user_bot_capability_active_uidx" ON "bot_mandates" USING btree ("user_id","bot_id","capability") WHERE "revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "bot_memories_bot_created_idx" ON "bot_memories" USING btree ("bot_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_memories_user_id_idx" ON "bot_memories" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "bot_messages_user_created_idx" ON "bot_messages" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_messages_recipient_created_idx" ON "bot_messages" USING btree ("recipient_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_messages_sender_created_idx" ON "bot_messages" USING btree ("sender_id","created_at");--> statement-breakpoint
CREATE INDEX "bot_messages_mission_id_idx" ON "bot_messages" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "bot_messages_processing_mission_idx" ON "bot_messages" USING btree ("processing_mission_id");--> statement-breakpoint
CREATE INDEX "bot_messages_inbox_idx" ON "bot_messages" USING btree ("recipient_kind","recipient_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_messages_report_mission_uidx" ON "bot_messages" USING btree ("mission_id") WHERE "kind" = 'report' AND "mission_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "bot_skills_bot_slug_uidx" ON "bot_skills" USING btree ("bot_id","skill_slug");--> statement-breakpoint
CREATE INDEX "bot_skills_user_id_idx" ON "bot_skills" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bot_workspace_files_bot_path_uidx" ON "bot_workspace_files" USING btree ("bot_id","path");--> statement-breakpoint
CREATE INDEX "bot_workspace_files_user_id_idx" ON "bot_workspace_files" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "computer_sessions_user_conversation_idx" ON "computer_sessions" USING btree ("user_id","conversation_id");--> statement-breakpoint
CREATE INDEX "computer_sessions_lease_idx" ON "computer_sessions" USING btree ("lease_expires_at");--> statement-breakpoint
CREATE INDEX "computer_sessions_billing_month_idx" ON "computer_sessions" USING btree ("billing_month");--> statement-breakpoint
CREATE INDEX "computer_sessions_bot_idx" ON "computer_sessions" USING btree ("bot_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "computer_sessions_single_generic_live_uidx" ON "computer_sessions" USING btree ((1)) WHERE "closed_at" IS NULL AND "bot_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "computer_sessions_bot_live_uidx" ON "computer_sessions" USING btree ("user_id","bot_id") WHERE "closed_at" IS NULL AND "bot_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "connectors_user_provider_uidx" ON "connectors" USING btree ("user_id","provider");--> statement-breakpoint
CREATE INDEX "connectors_user_id_idx" ON "connectors" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "connectors_status_idx" ON "connectors" USING btree ("status");--> statement-breakpoint
CREATE INDEX "consent_records_scope_idx" ON "consent_records" USING btree ("scope");--> statement-breakpoint
CREATE INDEX "consent_records_user_scope_idx" ON "consent_records" USING btree ("user_id","scope");--> statement-breakpoint
CREATE INDEX "consent_records_user_id_idx" ON "consent_records" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "conversations_user_updated_idx" ON "conversations" USING btree ("user_id","updated_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "conversations_bot_id_idx" ON "conversations" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "custom_mcp_servers_user_idx" ON "custom_mcp_servers" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "custom_mcp_servers_user_url_uidx" ON "custom_mcp_servers" USING btree ("user_id","url");--> statement-breakpoint
CREATE INDEX "email_codes_email_purpose_idx" ON "email_codes" USING btree ("email","purpose");--> statement-breakpoint
CREATE INDEX "email_codes_created_idx" ON "email_codes" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "evolution_cycles_user_status_idx" ON "evolution_cycles" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "evolution_cycles_user_started_idx" ON "evolution_cycles" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "executions_mission_id_idx" ON "executions" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "executions_user_id_idx" ON "executions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "executions_status_idx" ON "executions" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "executions_idempotency_key_uidx" ON "executions" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "guest_sessions_token_uidx" ON "guest_sessions" USING btree ("token");--> statement-breakpoint
CREATE INDEX "guest_sessions_user_id_idx" ON "guest_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "guest_sessions_ip_idx" ON "guest_sessions" USING btree ("ip");--> statement-breakpoint
CREATE INDEX "guest_sessions_created_at_idx" ON "guest_sessions" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "magic_link_tokens_email_idx" ON "magic_link_tokens" USING btree ("email");--> statement-breakpoint
CREATE INDEX "messages_conversation_created_idx" ON "messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_local_client_msg_uidx" ON "messages" USING btree ("conversation_id","role",("metadata"->>'clientMessageId')) WHERE ("messages"."metadata"->>'clientMessageId') IS NOT NULL;--> statement-breakpoint
CREATE INDEX "missions_user_id_idx" ON "missions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "missions_status_idx" ON "missions" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "missions_user_idempotency_uidx" ON "missions" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "missions_conversation_id_idx" ON "missions" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "missions_bot_id_idx" ON "missions" USING btree ("bot_id");--> statement-breakpoint
CREATE INDEX "missions_parent_mission_idx" ON "missions" USING btree ("parent_mission_id");--> statement-breakpoint
CREATE INDEX "missions_parent_user_idx" ON "missions" USING btree ("parent_mission_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "missions_share_token_uidx" ON "missions" USING btree ("share_token");--> statement-breakpoint
CREATE INDEX "model_catalog_pipeline_idx" ON "model_catalog" USING btree ("pipeline_tag");--> statement-breakpoint
CREATE UNIQUE INDEX "repo_analysis_user_repo_path_uidx" ON "repo_analysis" USING btree ("user_id","repo","path");--> statement-breakpoint
CREATE INDEX "repo_analysis_user_repo_status_idx" ON "repo_analysis" USING btree ("user_id","repo","status");--> statement-breakpoint
CREATE INDEX "repo_analysis_user_repo_head_idx" ON "repo_analysis" USING btree ("user_id","repo","head_sha");--> statement-breakpoint
CREATE UNIQUE INDEX "repo_knowledge_user_repo_path_uidx" ON "repo_knowledge" USING btree ("user_id","repo","path");--> statement-breakpoint
CREATE INDEX "repo_knowledge_user_repo_idx" ON "repo_knowledge" USING btree ("user_id","repo");--> statement-breakpoint
CREATE INDEX "repo_knowledge_user_module_idx" ON "repo_knowledge" USING btree ("user_id","module");--> statement-breakpoint
CREATE INDEX "repo_knowledge_user_risk_idx" ON "repo_knowledge" USING btree ("user_id","risk_tier");--> statement-breakpoint
CREATE UNIQUE INDEX "repo_scan_state_user_repo_uidx" ON "repo_scan_state" USING btree ("user_id","repo");--> statement-breakpoint
CREATE INDEX "research_sessions_user_qhash_idx" ON "research_sessions" USING btree ("user_id","question_hash","created_at");--> statement-breakpoint
CREATE INDEX "research_sessions_user_topic_idx" ON "research_sessions" USING btree ("user_id","topic","created_at");--> statement-breakpoint
CREATE INDEX "risk_acceptances_user_id_idx" ON "risk_acceptances" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "risk_acceptances_model_ref_idx" ON "risk_acceptances" USING btree ("model_ref");--> statement-breakpoint
CREATE INDEX "runtime_jobs_status_available_idx" ON "runtime_jobs" USING btree ("status","available_at");--> statement-breakpoint
CREATE INDEX "runtime_jobs_mission_id_idx" ON "runtime_jobs" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "runtime_jobs_user_id_idx" ON "runtime_jobs" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "runtime_jobs_locked_at_idx" ON "runtime_jobs" USING btree ("locked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "runtime_jobs_chat_build_active_uidx" ON "runtime_jobs" USING btree ("user_id",("payload"->>'conversationId')) WHERE kind = 'chat_build' AND status IN ('PENDING','RUNNING','WAITING_APPROVAL') AND ("runtime_jobs"."payload"->>'conversationId') IS NOT NULL;--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "store_activity_events_created_at_idx" ON "store_activity_events" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "store_activity_events_run_key_created_at_idx" ON "store_activity_events" USING btree ("run_key","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "store_conversion_entries_tag_channel_period_uidx" ON "store_conversion_entries" USING btree ("tag","channel","period_start","period_end");--> statement-breakpoint
CREATE INDEX "store_conversion_entries_tag_idx" ON "store_conversion_entries" USING btree ("tag");--> statement-breakpoint
CREATE INDEX "store_conversion_entries_period_end_idx" ON "store_conversion_entries" USING btree ("period_end" DESC NULLS FIRST);--> statement-breakpoint
CREATE UNIQUE INDEX "store_publications_video_channel_uidx" ON "store_publications" USING btree ("video_id","channel");--> statement-breakpoint
CREATE INDEX "store_publications_channel_state_idx" ON "store_publications" USING btree ("channel","state");--> statement-breakpoint
CREATE INDEX "store_publications_published_at_idx" ON "store_publications" USING btree ("published_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "store_run_requests_status_idx" ON "store_run_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "store_runs_created_at_idx" ON "store_runs" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE UNIQUE INDEX "store_videos_run_item_uidx" ON "store_videos" USING btree ("run_id","item_key");--> statement-breakpoint
CREATE INDEX "store_videos_state_created_at_idx" ON "store_videos" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "store_videos_created_at_idx" ON "store_videos" USING btree ("created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "supervision_actions_user_mission_idx" ON "supervision_actions" USING btree ("user_id","mission_id","created_at");--> statement-breakpoint
CREATE INDEX "tasks_mission_id_idx" ON "tasks" USING btree ("mission_id");--> statement-breakpoint
CREATE INDEX "tasks_status_idx" ON "tasks" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_mission_graph_node_uidx" ON "tasks" USING btree ("mission_id","graph_node_id");--> statement-breakpoint
CREATE INDEX "totp_secrets_user_id_idx" ON "totp_secrets" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_counters_user_day_uidx" ON "usage_counters" USING btree ("user_id","day");--> statement-breakpoint
CREATE INDEX "usage_counters_user_id_idx" ON "usage_counters" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_users_stripe_customer_id" ON "users" USING btree ("stripe_customer_id");-- Application-owned session cleanup trigger; included as custom SQL because
-- Drizzle schema declarations do not model PostgreSQL trigger functions.
CREATE OR REPLACE FUNCTION public.close_bot_session_on_unlink()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD.bot_id IS NOT NULL AND NEW.bot_id IS NULL AND NEW.closed_at IS NULL THEN
    NEW.status := 'expired';
    NEW.closed_at := now();
    NEW.error := COALESCE(NEW.error, 'bot desvinculado/removido: sessão encerrada automaticamente');
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE TRIGGER computer_sessions_close_on_bot_unlink
BEFORE UPDATE OF bot_id ON public.computer_sessions
FOR EACH ROW
EXECUTE FUNCTION public.close_bot_session_on_unlink();
