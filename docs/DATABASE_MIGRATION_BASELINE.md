# Drizzle migration baseline adoption — Plutão

## Current verified production state (2026-12-21)

- Neon project: `fragrant-boat-15398274`, production branch `br-snowy-rice-acm6pp70`, database `plutao`.
- A manual Neon snapshot was created before schema changes: `snap-dark-tooth-acnq5z25`.
- The production database contains the operational tables and data; this plan does not authorize deleting or truncating them.
- `drizzle.__drizzle_migrations` does not exist in production.
- The active journal has 54 entries through `0058_executions_user_fk`; historical numbering gaps and the duplicated `0020`/`0021` hardening SQL require reconciliation before adopting a new baseline.
- A disposable Neon clone created for validation contains 63 public tables and 712 columns. After adding `backup_codes` and `totp_secrets` to `schema.ts`, an automated name-level comparison found exact coverage: 63/63 table names and 712/712 column names, with no missing or extra names. This is a structural inventory check, not yet proof that types, defaults, indexes, constraints, or policies are identical. A separate index-name reconciliation also found all explicit Drizzle indexes represented in production after three missing indexes (`artifacts_user_id_idx`, `artifacts_mission_id_idx`, and `consent_records_user_scope_idx`) were tested on a temporary Neon branch and then applied to production. The three index definitions were re-queried on production after application.
- Production also contains 73 foreign keys, 62 primary keys, 12 unique constraints, 9 check constraints, 218 indexes, one trigger (`computer_sessions_close_on_bot_unlink`), and two public functions. The application trigger/function pair `computer_sessions_close_on_bot_unlink` / `close_bot_session_on_unlink()` must be represented in the canonical baseline as custom SQL, because Drizzle table declarations alone do not capture them. `show_db_tree()` is an operator helper and must be classified separately rather than assumed to be application schema.
- Production `executions` had 44 rows and zero orphaned `user_id` values.
- The missing FK `executions.user_id -> users.id ON DELETE CASCADE` was added and validated in production using Neon’s temporary-branch migration workflow. It is represented by migration `0058_executions_user_fk.sql` in this branch.
- Production drift was also reconciled additively: three missing indexes, four missing foreign keys, and the `sessions.created_at DEFAULT now()` were tested on disposable Neon branches before application. All four foreign keys were validated; the preflight found zero orphan rows for each relationship. These changes are recorded in `0059_production_schema_reconciliation.sql` and the journal.

## Mandatory safety rule

The normal `drizzle-kit migrate` command is deliberately blocked until baseline adoption is implemented and verified. With no production ledger, Drizzle may treat historical migrations as unapplied and attempt to replay them. Do not run `drizzle-kit migrate`, `drizzle-kit push`, or replay the historical SQL against production.

## Verified schema parity

On a disposable clone of the current production branch, the following catalog comparisons now match the Drizzle modules:

- 63/63 public tables.
- 712/712 columns, including PostgreSQL types, nullability, and default-presence checks.
- 77/77 foreign keys, including `ON DELETE` actions.
- 9/9 CHECK constraints.
- 218/218 indexes, including partial and expression indexes.
- 62 primary keys and 12 unique constraints are represented in the Drizzle model.

The baseline generator is isolated at `packages/db/drizzle.baseline.config.ts` and writes to `packages/db/drizzle-baseline/`, leaving the historical migration directory untouched. The `DB Baseline Generation` workflow produces and retains the SQL + Drizzle snapshot artifact. The generated baseline still needs the verified `computer_sessions_close_on_bot_unlink` trigger and `close_bot_session_on_unlink()` function appended as custom SQL; the operator helper `show_db_tree()` is intentionally excluded.

## Baseline adoption procedure

1. Inventory every production schema object: tables, columns, types, defaults, nullability, constraints, indexes, sequences, views, functions, triggers, extensions, and policies. Include all schema modules, not only `schema.ts`.
2. Compare the inventory against every Drizzle schema module and every migration SQL file. Resolve differences explicitly; do not generate the baseline from TypeScript alone.
3. Produce a canonical baseline SQL and a matching Drizzle snapshot from the reconciled schema. Archive the old migration SQL/journal/snapshots under a clearly non-executable historical directory; preserve them in Git.
4. Create an empty disposable Neon branch and prove the baseline creates the complete schema from zero.
5. Compare the resulting empty-branch schema with production using a catalog-level diff. The diff must be empty or every intentional difference documented and fixed.
6. Implement a controlled adoption step for existing databases that records the baseline as already present without executing baseline DDL on production. It must verify a schema fingerprint before writing any ledger record.
7. On a second disposable branch cloned from production, test adoption, then apply one new additive migration (0058 is already physically present in production and must be treated accordingly). Verify the ledger, hashes, timestamps, and schema fingerprint.
8. Prove rerunning the migration command is a no-op; prove a mismatch fails closed; prove a failed migration does not advance the ledger.
9. Validate backup/restore procedure and rollback boundaries before any production ledger bootstrap.
10. Only after all proofs pass, enable the migration command for production and document the operator procedure.

## Current code corrections in this PR

- Drizzle Kit schema discovery includes all `schema*.ts` modules.
- `backup_codes` and `totp_secrets` are now included in the Drizzle schema from verified production catalog definitions.
- Runtime Drizzle client includes `schema-events` and `schema-artemis` in its schema object.
- The missing `executions.user_id` FK is represented as migration 0058.
- The package migration script fails closed while the production ledger is absent and baseline adoption is not yet implemented.

## Not authorized by this plan

- Deleting users, conversations, messages, bots, missions, executions, run events, gates, credentials, or any other operational data.
- Rebuilding or replacing the production database.
- Running historical migrations against production.
- Creating or populating `drizzle.__drizzle_migrations` with guessed hashes/timestamps.
## Empty-schema replay validation

The generated baseline SQL plus the custom session trigger/function was replayed into a new, empty schema named `baseline_validation_v2` on a disposable Neon branch cloned from production. The replay completed successfully.

Post-replay catalog comparison against production returned zero differences for:

- Table/column inventory and column types, nullability, and defaults: 63 tables / 712 columns.
- Index names and definitions: 218 indexes.
- Primary-key and unique constraints: 62 primary keys / 12 unique constraints.
- CHECK constraints: 9.
- Foreign-key semantics and delete actions: 77.
- Application trigger and function: one each, with matching definitions.

Foreign-key constraint names are not identical between the historical production schema and the fresh Drizzle baseline, but the table/column relationships and ON DELETE semantics match exactly. Unique and primary-key names are aligned. This is intentional: the baseline is a clean reconstruction of the same schema, not a replay of legacy naming accidents.

This proves the baseline DDL can build the complete schema in an empty namespace. Production still has no Drizzle migration ledger; adoption/stamping and a subsequent real migration remain separate validation steps. The production migration command remains blocked until those steps are tested safely.
## Real migrator and existing-schema adoption tests

The GitHub baseline workflow now runs the real Drizzle migrator against a fresh PostgreSQL 17 service. It applies the generated baseline, verifies the public table count and migration ledger, then runs a second smoke migration through a copied journal/config. Both steps passed: the baseline was recorded once, and the second migration was applied as the next ledger entry.

A separate disposable Neon clone of production was used to simulate adoption of an already-existing schema. The exact baseline SQL SHA-256 and journal timestamp were stamped into a test-only Drizzle ledger without replaying baseline DDL. A subsequent probe-table migration was then applied and recorded. The clone retained the original operational row counts (643 messages, 44 executions, 56 runs, 30 gates); only the probe table and test ledger were added.

No ledger was created or stamped in production. Production's `drizzle.__drizzle_migrations` remains absent, and the production migration command remains blocked pending final review/approval of the adoption procedure.
