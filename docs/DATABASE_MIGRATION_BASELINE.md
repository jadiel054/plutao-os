# Drizzle migration baseline adoption — Plutão

## Current verified production state (2026-12-21)

- Neon project: `fragrant-boat-15398274`, production branch `br-snowy-rice-acm6pp70`, database `plutao`.
- A manual Neon snapshot was created before schema changes: `snap-dark-tooth-acnq5z25`.
- The production database contains the operational tables and data; this plan does not authorize deleting or truncating them.
- `drizzle.__drizzle_migrations` does not exist in production.
- The active journal has 53 entries through `0057_runs_run_events_gates`; the journal has historical numbering gaps. Those gaps are not proof of missing schema changes.
- Production `executions` had 44 rows and zero orphaned `user_id` values.
- The missing FK `executions.user_id -> users.id ON DELETE CASCADE` was added and validated in production using Neon’s temporary-branch migration workflow. It is represented by migration `0058_executions_user_fk.sql` in this branch.

## Mandatory safety rule

The normal `drizzle-kit migrate` command is deliberately blocked until baseline adoption is implemented and verified. With no production ledger, Drizzle may treat historical migrations as unapplied and attempt to replay them. Do not run `drizzle-kit migrate`, `drizzle-kit push`, or replay the historical SQL against production.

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
- Runtime Drizzle client includes `schema-events` and `schema-artemis` in its schema object.
- The missing `executions.user_id` FK is represented as migration 0058.
- The package migration script fails closed while the production ledger is absent and baseline adoption is not yet implemented.

## Not authorized by this plan

- Deleting users, conversations, messages, bots, missions, executions, run events, gates, credentials, or any other operational data.
- Rebuilding or replacing the production database.
- Running historical migrations against production.
- Creating or populating `drizzle.__drizzle_migrations` with guessed hashes/timestamps.
