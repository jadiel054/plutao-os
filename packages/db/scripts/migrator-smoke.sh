#!/usr/bin/env bash
# Final migrator validation on a DISPOSABLE Neon branch only.
# The connection string arrives exclusively via DATABASE_URL_UNPOOLED env of
# the single workflow step that fetched it (direct/unpooled) from the Neon
# API after validating project/branch identity. Never printed: no set -x,
# psql gets it via env.
# Production secrets (DATABASE_URL, NEON_DB_*) are deliberately NOT used.
set -euo pipefail
cd "$(dirname "$0")/.."   # packages/db

: "${DATABASE_URL_UNPOOLED:?missing disposable branch connection URI}"
case "$DATABASE_URL_UNPOOLED" in
  *-pooler*) echo "Refusing pooled Neon URL; use the direct branch URL." >&2; exit 1 ;;
esac
export PLUTAO_ADOPT_CONFIRM=adopt-baseline

psql_q() { psql "$DATABASE_URL_UNPOOLED" -v ON_ERROR_STOP=1 -Atc "$1"; }

# Row-count fingerprint of every pre-existing public table (probe excluded),
# so we can prove the smoke migration touched no existing data.
counts() {
  psql_q "SELECT string_agg(t || '=' || c, ',' ORDER BY t) FROM (
    SELECT table_name AS t,
           (xpath('/row/cnt/text()',
                  query_to_xml(format('SELECT count(*) AS cnt FROM public.%I', table_name),
                               false, true, '')))[1]::text AS c
    FROM information_schema.tables
    WHERE table_schema='public' AND table_type='BASE TABLE'
      AND table_name <> 'baseline_smoke_probe') s"
}

echo "== pre-checks =="
TABLES_BEFORE=$(psql_q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")
COUNTS_BEFORE=$(counts)
echo "public tables before: $TABLES_BEFORE"

# Adoption is idempotent: dry-run verifies fingerprint, adopt stamps the
# baseline row or reports already-adopted. Aborts before any write on drift.
node scripts/adopt-baseline.mjs --dry-run | tee /tmp/smoke-dry.json
grep -Eq 'dry-run-ok|already-adopted' /tmp/smoke-dry.json
node scripts/adopt-baseline.mjs | tee /tmp/smoke-adopt.json
grep -Eq '"status": "(adopted|already-adopted)"' /tmp/smoke-adopt.json

EXPECTED_HASH=$(sha256sum drizzle-baseline/0000_plutao_baseline.sql | cut -d' ' -f1)
EXPECTED_WHEN=$(node -e 'const j=require("./drizzle-baseline/meta/_journal.json"); process.stdout.write(String(j.entries[0].when));')
FIRST_ROW=$(psql_q "SELECT hash || '|' || created_at FROM drizzle.__drizzle_migrations ORDER BY id LIMIT 1")
test "$FIRST_ROW" = "$EXPECTED_HASH|$EXPECTED_WHEN"
LEDGER_BEFORE=$(psql_q 'SELECT count(*) FROM drizzle.__drizzle_migrations')
echo "ledger rows before smoke: $LEDGER_BEFORE (baseline row verified)"

echo "== build temporary 0001 probe migration (not committed) =="
rm -rf drizzle-baseline-smoke drizzle.baseline.smoke.config.ts
cp -R drizzle-baseline drizzle-baseline-smoke
node <<'NODE'
const fs = require("node:fs");
const dir = "drizzle-baseline-smoke";
const journalPath = dir + "/meta/_journal.json";
const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
if (journal.entries.length !== 1) throw new Error("expected journal with only 0000");
const when = Math.max(Date.now(), journal.entries[0].when + 1);
fs.writeFileSync(dir + "/0001_smoke_probe.sql",
  "CREATE TABLE public.baseline_smoke_probe (id uuid PRIMARY KEY DEFAULT gen_random_uuid());\n");
journal.entries.push({ idx: 1, version: "7", when, tag: "0001_smoke_probe", breakpoints: true });
fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2) + "\n");
NODE
cat > drizzle.baseline.smoke.config.ts <<'TS'
import { defineConfig } from "drizzle-kit";
export default defineConfig({
  schema: "./src/schema*.ts",
  out: "./drizzle-baseline-smoke",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL_UNPOOLED! },
  strict: true,
});
TS
trap 'rm -rf drizzle-baseline-smoke drizzle.baseline.smoke.config.ts' EXIT

echo "== real Drizzle migrator: apply 0001 =="
npx drizzle-kit migrate --config=drizzle.baseline.smoke.config.ts
test "$(psql_q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='baseline_smoke_probe'")" = "1"
test "$(psql_q 'SELECT count(*) FROM drizzle.__drizzle_migrations')" = "$((LEDGER_BEFORE + 1))"

echo "== rerun migrator + adoption: both must be no-ops =="
npx drizzle-kit migrate --config=drizzle.baseline.smoke.config.ts
test "$(psql_q 'SELECT count(*) FROM drizzle.__drizzle_migrations')" = "$((LEDGER_BEFORE + 1))"
node scripts/adopt-baseline.mjs | tee /tmp/smoke-adopt-again.json
grep -q already-adopted /tmp/smoke-adopt-again.json
test "$(psql_q 'SELECT count(*) FROM drizzle.__drizzle_migrations')" = "$((LEDGER_BEFORE + 1))"

echo "== existing data untouched =="
test "$(counts)" = "$COUNTS_BEFORE"
test "$(psql_q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")" = "$((TABLES_BEFORE + 1))"
echo "SMOKE OK: 0001 applied by real migrator, reruns no-op, counts identical."
echo "Disposable branch now holds baseline_smoke_probe + its ledger row; delete the branch after review."
