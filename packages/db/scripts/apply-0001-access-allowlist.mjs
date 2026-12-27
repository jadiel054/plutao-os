#!/usr/bin/env node
/**
 * One-shot, idempotent application of migration 0001_access_allowlist to
 * production (authorized by Jadiel 2026-12-27). Runs inside GitHub Actions
 * where DATABASE_URL is a secret; the value is never printed.
 *
 * Safety:
 * - Single transaction under an advisory lock; any divergence aborts.
 * - Verifies the Drizzle ledger starts with the adopted baseline row.
 * - Applies the committed 0001 SQL verbatim only if the tables are absent;
 *   if present, verifies seeds instead (rerun = no-op).
 * - Stamps the ledger row (sha256 of the SQL file, journal `when`) if absent.
 * - Reads back tables, seeds, ledger and user/session counts before commit.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const baselineDir = path.join(here, "..", "drizzle-baseline");
const journal = JSON.parse(
  readFileSync(path.join(baselineDir, "meta", "_journal.json"), "utf8"),
);
const baselineEntry = journal.entries[0];
const entry = journal.entries.find((e) => e.tag === "0001_access_allowlist");
if (!entry) throw new Error("0001_access_allowlist not in journal");
const sql = readFileSync(path.join(baselineDir, `${entry.tag}.sql`), "utf8");
const baselineSql = readFileSync(
  path.join(baselineDir, `${baselineEntry.tag}.sql`),
);
const hash = createHash("sha256").update(sql).digest("hex");
const baselineHash = createHash("sha256").update(baselineSql).digest("hex");
const SEEDS = ["jadielalves54@gmail.com", "edilurdemaria8@gmail.com"];

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL secret missing");

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('plutao-apply-0001-access-allowlist'))",
  );

  const ledgerReg = await client.query(
    "SELECT to_regclass('drizzle.__drizzle_migrations') AS reg",
  );
  if (!ledgerReg.rows[0].reg) throw new Error("ledger absent; aborting");
  const ledger = await client.query(
    "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id",
  );
  const first = ledger.rows[0];
  if (!first || first.hash !== baselineHash) {
    throw new Error("ledger first row is not the adopted baseline; aborting");
  }

  const countsBefore = {};
  for (const table of ["users", "sessions"]) {
    const reg = await client.query("SELECT to_regclass($1) AS reg", [table]);
    countsBefore[table] = reg.rows[0].reg
      ? Number(
          (await client.query(`SELECT count(*)::int AS n FROM "${table}"`))
            .rows[0].n,
        )
      : null;
  }

  const existing = await client.query(
    "SELECT to_regclass('access_allowlist') AS allowlist, to_regclass('access_requests') AS requests",
  );
  const { allowlist, requests } = existing.rows[0];
  let applied = false;
  if (!allowlist && !requests) {
    for (const statement of sql.split("--> statement-breakpoint")) {
      const trimmed = statement.trim();
      if (trimmed) await client.query(trimmed);
    }
    applied = true;
  } else if (!allowlist || !requests) {
    throw new Error("partial state: only one access table exists; aborting");
  }

  const ledgerHas0001 = ledger.rows.some((r) => r.hash === hash);
  if (!ledgerHas0001) {
    await client.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
      [hash, entry.when],
    );
  }

  const seeds = await client.query(
    "SELECT email FROM access_allowlist ORDER BY email",
  );
  const seedEmails = seeds.rows.map((r) => r.email);
  for (const seed of SEEDS) {
    if (!seedEmails.includes(seed)) throw new Error(`seed missing: ${seed}`);
  }
  const requestsCount = Number(
    (await client.query("SELECT count(*)::int AS n FROM access_requests"))
      .rows[0].n,
  );
  const ledgerAfter = await client.query(
    "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id",
  );
  const countsAfter = {};
  for (const table of ["users", "sessions"]) {
    countsAfter[table] =
      countsBefore[table] === null
        ? null
        : Number(
            (await client.query(`SELECT count(*)::int AS n FROM "${table}"`))
              .rows[0].n,
          );
    if (countsAfter[table] !== countsBefore[table]) {
      throw new Error(`count changed for ${table}; aborting`);
    }
  }

  await client.query("COMMIT");
  console.log(
    JSON.stringify(
      {
        applied,
        ledgerStamped: !ledgerHas0001,
        ledgerRows: ledgerAfter.rows.length,
        allowlistEmails: seedEmails,
        accessRequests: requestsCount,
        countsBefore,
        countsAfter,
      },
      null,
      2,
    ),
  );
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(`FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
