# Migrations — @plutao/db

> **Historical archive — non-executable.** This directory is the pre-ledger
> chain (55 journal entries, idx 0–54, through `0059`). It was applied
> physically to production without a Drizzle ledger and must never be
> replayed. Future migrations live in `../drizzle-baseline/` on top of
> `0000_plutao_baseline`; adoption of that baseline on an existing
> database is `../scripts/adopt-baseline.mjs` (see
> `docs/DATABASE_MIGRATION_BASELINE.md`). Production `npm run migrate`
> stays fail-closed until adoption is proven on the Neon safety clone
> and a production window is explicitly approved.

## Baseline (`0000_baseline`)

Reflects the Neon database **plutao** as of 2026-09-09:

- 8 tables: users, sessions, password_reset_tokens, projects, agents, missions, tasks, audit_events
- Already applied and verified on Neon (operator)
- SQL uses `IF NOT EXISTS` / exception handlers — non-destructive if re-run by mistake

### Pre-baseline tables (fresh installs)

One production table predates the baseline and is not created by any migration:
`chat_messages` (referenced only by `0005_messages_edited`, which adds `edited_at`).
It has no Drizzle model and no application queries (vestigial). The full chain
0000→0042 applies cleanly on a fresh database once a minimal `chat_messages`
bootstrap exists — `officeMigrations.pg.integration.test.ts` reproduces exactly
this state (CI `integration` job): it creates the table, applies the whole chain
in journal order and asserts the final 0040/0041/0042 structure. Production Neon
already has the real table, so nothing needs to be applied there.

## Additive migrations

| Tag | Purpose | Notes |
|-----|---------|-------|
| `0001_executions` | Durable Runtime `executions` table + indexes | Also bootstrapped at runtime by `ensureExecutionsTable()` for deploys that predate migrate |
| `0002_missions_idempotency_key` | Column `missions.idempotency_key` + UNIQUE `(user_id, idempotency_key)` | Required for atomic Pending Intent idempotency. Safe (`IF NOT EXISTS`). **Apply on production Neon with direct URL.** |
| `0003_artifacts` | Artifacts table | Mission/workspace files metadata |
| `0004_connectors` | MCP/OAuth `connectors` table | Tokens encrypted at app layer. **Required before GitHub OAuth works.** See `docs/CONECTORES_M5.md`. |
| `0020_mcp_oauth_clients` | MCP OAuth dynamic clients + persistent IP-hash rate limit | Apply before deploying `/api/oauth/register`; old manual client IDs remain supported. |
| `0021_hardening_write_gates` | `write_gates.payload_hash`, single-use consumption fields and status index | Additive/idempotent hardening for server-side write-gate ownership, payload binding and replay prevention. Apply with the direct Neon URL before deploying the final hardening branch. |
| `0022_persistent_guards` | Persistent MCP rate-limit buckets, mandatory write-gate TTL and reaper indexes | Additive/idempotent. Apply with the direct Neon URL before deploying `security/persistent-guards`; it backfills gate expiry to 15 minutes. |
| `0023_plan_entitlement_lock` | `users.plan_locked` | Additive/idempotent. Billing webhooks continue syncing Stripe identifiers but cannot overwrite a manually granted plan when this flag is true. |
| `0024_autonomous_platform_foundation` | Durable `runtime_jobs` queue with leases, retries and execution ownership | Additive/idempotent. Apply with the direct Neon URL before enabling the runtime worker cron. |
| `0025_mission_intake` | Mission creation source and optional conversation ownership link | Additive/idempotent. Apply with the direct Neon URL before deploying the unified mission intake endpoint. |
| `0026_mission_graph_v2` | Nullable `graph_version` and `mission_graph` definition on missions | Additive/idempotent. Apply before deploying graph persistence or the serial graph worker. |
| `0036_custom_bots` | `agents.kind/description/avatar/instructions/tools/knowledge/model/memory_enabled/welcome_message/is_favorite/is_archived/status` + `conversations.bot_id` (FK `agents.id`, `ON DELETE SET NULL`) | Additive/idempotent. Existing `agents` rows stay `kind='primary'` (Nix); conversations are filtered by `bot_id`. See `docs/BOTS.md`. |
| `0037_bot_operators` | `agents.avatar_url/handle/autonomy_level` (+ `agents_user_handle_uidx`), `missions.bot_id` (FK `agents.id` ON DELETE SET NULL) + index, tables `bot_workspace_files` / `bot_messages` / `bot_memories` | Additive/idempotent. Bot operator environments: persistent DB-backed workspace, internal network messages, durable per-bot memory, delegation binding on missions. Apply with the direct Neon URL before deploying; the new `/api/bots/[id]/workspace\|messages\|memories\|tasks\|avatar` routes require these tables. |
| `0038_bot_inbox_processing` | `bot_messages.status` (default `pending`), `bot_messages.processing_mission_id` (FK `missions.id` ON DELETE SET NULL), `bot_messages.processed_at` + inbox/processing indexes | Additive/idempotent. Enables real inbox delivery: messages destined to a bot are processed by a durable mission (`inbox:<message_id>` idempotency key) and the status column tracks pending → queued → processed/failed/dropped. Apply together with 0037 before deploying the message-delivery flow. |
| `0039_bot_report_unique` | Unique partial index `bot_messages_report_mission_uidx` on `bot_messages (mission_id) WHERE kind = 'report' AND mission_id IS NOT NULL` | Additive/idempotent. Strong report idempotency: the database itself guarantees at most one final report per bot mission; the worker treats a unique-violation as idempotent success (`ALREADY_REPORTED`) after re-checking the winning report. **Preflight required**: if real data already has 2+ reports for the same mission, index creation fails safely (no data loss) — run the documented preflight `SELECT` (see the SQL header), reconcile deterministically (keep the earliest report by `created_at, id`; review duplicates manually before removing), then re-run the `CREATE`. Apply together with 0037/0038 before deploying the worker report flow. |
| `0040_bot_office_hierarchy` | `missions.parent_mission_id` (self FK `ON DELETE SET NULL`) + `missions.delegation_role` text + indexes `missions_parent_mission_idx`, `missions_parent_user_idx (parent_mission_id, user_id)` | Additive/idempotent. Digital Office hierarchy: links delegated missions to their origin mission (Nix→bot, bot→bot) so Nix/the Office can query the delegation tree, the accountable owner, and orphaned/blocked sub-missions; `delegation_role` records the responsibility assigned at delegation time (≤120 chars, server-validated). Apply after 0037–0039. |
| `0041_bot_computer_sessions` | `computer_sessions.bot_id` (FK `agents.id` `ON DELETE SET NULL`) + replaces the global `computer_sessions_single_live_uidx` with two partial unique indexes: `computer_sessions_single_generic_live_uidx ((1)) WHERE closed_at IS NULL AND bot_id IS NULL` (generic browser sessions keep the one-live-session policy) and `computer_sessions_bot_live_uidx (user_id, bot_id) WHERE closed_at IS NULL AND bot_id IS NOT NULL` (one live session per user+bot; different bots of the same user run in parallel) + query index `computer_sessions_bot_idx (bot_id, user_id)` + trigger `computer_sessions_close_on_bot_unlink` (a bot unlink/deletion CLOSES any live session of that bot as `expired` before `bot_id` becomes NULL — no orphan live sessions, no generic-unique conflict, history preserved) | Additive except the DROPPED global index (no data touched). Concurrency guarantee lives in PostgreSQL, not TypeScript. **Statement order is deliberate**: both new partial unique indexes (and the trigger) are created BEFORE the old global index is dropped — there is never a window without a uniqueness gate, so concurrent Vercel instances can never both reserve during the migration. **Preflight required**: run the documented live-rows `SELECT` before swapping the indexes (anomalous duplicates close deterministically after human review — see SQL header). Rollback documented in the SQL header (drops trigger first, then indexes, recreates the 0031 global gate, drops the column). Apply after 0040; required before deploying per-bot computer sessions (Escritório Digital). |
| `0042_bot_lifecycle_generation` | `agents.lifecycle_generation` (integer NOT NULL DEFAULT 0) — monotonic LIFECYCLE GENERATION token (fencing/CAS). Every concluded archive/restore transition increments it in the SAME UPDATE as the commit. Feeds: (1) revert CAS — a failed-archive revert only applies `WHERE lifecycle_generation = captured` (0 rows = a concurrent legitimate transition won; never overwritten); (2) strict-close fencing — an old archive/restore only closes sessions it captured by id and only while the generation is unchanged (an old operation NEVER closes a newer-generation session); (3) transition idempotency (CAS requires the origin state). The reserve gate itself is row-lock based: `INSERT ... SELECT ... FROM agents ... FOR UPDATE` (store) blocks on the concurrent transition and re-evaluates the freshest row (EvalPlanQual) — no reservation is authorized from a stale bot read. | Purely additive and safe with existing data (DEFAULT 0; PostgreSQL 11+ does not rewrite the table for a constant default). No locks of concern. Rollback documented in the SQL header (`DROP COLUMN IF EXISTS lifecycle_generation`; the previous round-6 code path works without reading it — `getBotLifecycle` degrades). Apply after 0041; required before deploying the round-7 concurrency protocol. |

| `0044_nix_self_knowledge` | Tables `repo_knowledge` (unique `(user_id, repo, path)`; `head_sha` for incremental refresh; `risk_tier` normal/relevant/critical; `relations` jsonb) and `evolution_cycles` (persisted 12-step self-evolution journal: `step`, `findings`/`decisions`/`results` jsonb, `report`, `mission_id`) | Additive/idempotent (`IF NOT EXISTS` everywhere, no data touched). Preflight: none required; re-run safe. Rollback: `DROP TABLE IF EXISTS evolution_cycles; DROP TABLE IF EXISTS repo_knowledge;`. Apply with the direct Neon URL before deploying the Nix self-knowledge/evolution front; `/api/cron/self-evolution` and the `self.*` internal tools degrade gracefully (feature unavailable) while the tables are absent. |

| `0045_nix_deep_knowledge` | Tables `repo_analysis` (content-level knowledge, unique `(user_id, repo, path)`, `blob_sha` for per-file incremental analysis, `status` analyzed/pending/failed for progressive coverage with checkpoints, `facts` jsonb), `repo_scan_state` (per-repo cursor/checkpoint: last HEAD, last path, DETAILED coverage counters — analyzed, partial, unsupported, skipped, pending, failed — so coverage is never an artificial 100%), `research_sessions` (research memory: question hash with NON-unique index — history of the same question enables change detection between queries; sources with fetched-evidence, findings, alternatives with pros/cons/cost/risk, conclusions, `previous_session_id` + `changed_since_last`), `cron_cursors` (fair per-user rotation, no starvation, ATOMIC per-user execution lease `lease_until`/`lease_owner` — real mutual exclusion with expiry and crash recovery) and `supervision_actions` (auditable supervision decisions: cause, attempt, target bot, reason — basis for backoff/dedup) | Additive/idempotent (`IF NOT EXISTS`; no existing data touched). Preflight: none. Rollback: `DROP TABLE IF EXISTS supervision_actions; DROP TABLE IF EXISTS cron_cursors; DROP TABLE IF EXISTS research_sessions; DROP TABLE IF EXISTS repo_scan_state; DROP TABLE IF EXISTS repo_analysis;`. Apply with the direct Neon URL before deploying the v2 self-knowledge/deep-research front; all new modules degrade gracefully (fail-closed) while the tables are absent. |

Journal: `meta/_journal.json` lists the 55 historical tags (idx 0–54, through `0059_production_schema_reconciliation`). It is an archive record, not proof of a production ledger — production has no `drizzle.__drizzle_migrations` yet.

## Operator procedure (existing Neon)

1. Use **direct** connection only: `DATABASE_URL_UNPOOLED` (never pooled for migrate).
2. From repo root:

```bash
export DATABASE_URL_UNPOOLED="postgresql://...@...neon.tech/plutao?sslmode=require"
npm run migrate -w @plutao/db
```

3. Do **not** re-run `0000_baseline.sql` on production.
4. Future schema changes: edit `src/schema.ts` → `npm run generate -w @plutao/db` → review SQL → migrate with direct URL.

Never run migrations over the pooled connection.
