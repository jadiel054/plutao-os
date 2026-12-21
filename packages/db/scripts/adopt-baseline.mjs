#!/usr/bin/env node
/**
 * One-shot Drizzle baseline adoption for an EXISTING database whose schema
 * already matches the baseline (production / a clone of it).
 *
 * What it does, in ONE transaction under an advisory lock:
 *   1. Reads the baseline SQL + journal, computes the SHA-256 itself.
 *   2. Fingerprints the live catalog and diffs it against the fingerprint
 *      derived from the committed Drizzle snapshot (+ custom trigger).
 *      Any divergence aborts BEFORE any write.
 *   3. Creates the Drizzle ledger (drizzle.__drizzle_migrations) if absent
 *      and stamps exactly one row: hash = SHA-256 of the baseline SQL,
 *      created_at = journal `when`. Baseline DDL is NEVER executed.
 *   4. If the ledger already starts with that exact row, it is a no-op
 *      (later migrations after the baseline are preserved).
 *   5. A non-empty ledger whose first row does not match is refused.
 *
 * Safety:
 *   - Writes require PLUTAO_ADOPT_CONFIRM=adopt-baseline.
 *   - Pooled Neon URLs (-pooler host) are refused; use the direct URL.
 *   - --dry-run verifies fingerprint + ledger state and writes nothing.
 *
 * Usage:
 *   DATABASE_URL_UNPOOLED=... PLUTAO_ADOPT_CONFIRM=adopt-baseline \
 *     node packages/db/scripts/adopt-baseline.mjs [--dry-run]
 *   node packages/db/scripts/adopt-baseline.mjs --print-expected-fingerprint
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const printExpected = args.includes("--print-expected-fingerprint");
const baselineDirArg = args.find((a) => a.startsWith("--baseline-dir="));
const baselineDir = baselineDirArg
  ? path.resolve(baselineDirArg.split("=")[1])
  : path.join(here, "..", "drizzle-baseline");

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Normalize a SQL expression/default/predicate for catalog comparison. */
export function normalizeExpr(expr) {
  if (expr == null) return "";
  let s = String(expr).trim().toLowerCase();
  s = s.replace(/"([a-z0-9_]+)"/g, "$1");
  s = s.replace(/::[a-z][a-z0-9_ ]*(\[\])?/g, "");
  // Catalog renders interval '15 minutes' as '00:15:00'::interval.
  s = s.replace(/interval '(\d+) minutes?'/g, (_, m) => {
    const mins = Number(m);
    const hh = String(Math.floor(mins / 60)).padStart(2, "0");
    const mm = String(mins % 60).padStart(2, "0");
    return `'${hh}:${mm}:00'`;
  });
  s = s.replace(/interval '(\d+) hours?'/g, (_, h) => `'${String(Number(h)).padStart(2, "0")}:00:00'`);
  s = s.replace(/\s+/g, " ");
  // Strip redundant outer parens repeatedly.
  for (;;) {
    const t = s.trim();
    if (t.startsWith("(") && t.endsWith(")")) {
      let depth = 0;
      let wraps = true;
      for (let i = 0; i < t.length; i++) {
        if (t[i] === "(") depth++;
        else if (t[i] === ")") depth--;
        if (depth === 0 && i < t.length - 1) { wraps = false; break; }
      }
      if (wraps) { s = t.slice(1, -1); continue; }
    }
    break;
  }
  s = s.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
  s = s.replace(/\s*,\s*/g, ",");
  s = s.replace(/([a-z0-9_])\s*([=<>])\s*/g, "$1$2");
  s = s.replace(/\s*([=<>])\s*(')/g, "$1$2");
  // pg_get_constraintdef/pg_get_expr rewrite IN (...) as = ANY (ARRAY[...])
  // and NOT IN (...) as <> ALL (ARRAY[...]); canonicalize both spellings.
  s = s.replace(/\(([a-z0-9_]+)\)/g, "$1");
  s = s.replace(/\s*(->>|->)\s*/g, "$1");
  s = s.replace(/\b[a-z0-9_]+\.([a-z0-9_]+)/g, "$1");
  s = s.replace(/([a-z0-9_.]+)\s*=\s*any \(array\[([^\]]*)\]\)/g, "$1 in ($2)");
  s = s.replace(/([a-z0-9_.]+)\s*<>\s*all \(array\[([^\]]*)\]\)/g, "$1 not in ($2)");
  // Catalog parenthesizes each AND operand; snapshot predicates do not.
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\(([^()]*(?:\([^()]*\))?[^()]*)\)(?=\s+and\s+)/g, "$1");
    s = s.replace(/(?<=\sand\s)\(([^()]*(?:\([^()]*\))?[^()]*)\)/g, "$1");
  }
  s = s.replace(/\s+in\s+\(/g, " in (");
  s = s.replace(/\s+not in\s+\(/g, " not in (");
  return s.trim();
}

function loadBaseline() {
  const journal = JSON.parse(
    readFileSync(path.join(baselineDir, "meta", "_journal.json"), "utf8"),
  );
  if (!journal.entries?.length) throw new Error("baseline journal is empty");
  const entry = journal.entries[0];
  const sql = readFileSync(path.join(baselineDir, `${entry.tag}.sql`));
  const snapshot = JSON.parse(
    readFileSync(path.join(baselineDir, "meta", "0000_snapshot.json"), "utf8"),
  );
  return { entry, sql, hash: sha256(sql), snapshot };
}

/** Expected fingerprint lines derived from the committed snapshot. */
export function expectedFingerprint(snapshot) {
  const lines = [];
  for (const table of Object.values(snapshot.tables)) {
    lines.push(`table:${table.name}`);
    const pkCols = [];
    for (const col of Object.values(table.columns)) {
      lines.push(
        `column:${table.name}.${col.name}:${col.type}:${col.notNull ? "notnull" : "null"}:${normalizeExpr(col.default ?? "")}`,
      );
      if (col.primaryKey) pkCols.push(col.name);
    }
    if (pkCols.length) {
      lines.push(`pk:${table.name}:${pkCols.join(",")}`);
      lines.push(
        `index:${table.name}_pkey:${table.name}:unique:btree:${pkCols.map((c) => `${c} asc nullslast`).join(",")}:`,
      );
    }
    for (const cpk of Object.values(table.compositePrimaryKeys ?? {})) {
      lines.push(`pk:${table.name}:${cpk.columns.join(",")}`);
      lines.push(
        `index:${cpk.name}:${table.name}:unique:btree:${cpk.columns.map((c) => `${c} asc nullslast`).join(",")}:`,
      );
    }
    for (const u of Object.values(table.uniqueConstraints ?? {})) {
      lines.push(`unique:${table.name}:${u.name}:${u.columns.join(",")}`);
      lines.push(
        `index:${u.name}:${table.name}:unique:btree:${u.columns.map((c) => `${c} asc nullslast`).join(",")}:`,
      );
    }
    for (const fk of Object.values(table.foreignKeys ?? {})) {
      lines.push(
        `fk:${fk.tableFrom}:${fk.columnsFrom.join(",")}->${fk.tableTo}:${fk.columnsTo.join(",")}:delete=${fk.onDelete}:update=${fk.onUpdate}:validated`,
      );
    }
    for (const c of Object.values(table.checkConstraints ?? {})) {
      lines.push(`check:${table.name}:${c.name}:${normalizeExpr(c.value)}:validated`);
    }
    for (const idx of Object.values(table.indexes ?? {})) {
      const cols = idx.columns
        .map((c) => `${normalizeExpr(c.expression)} ${c.asc ? "asc" : "desc"} nulls${c.nulls ?? "last"}`)
        .join(",");
      lines.push(
        `index:${idx.name}:${table.name}:${idx.isUnique ? "unique" : "plain"}:${idx.method}:${cols}:${normalizeExpr(idx.where ?? "")}`,
      );
    }
  }
  // Custom SQL appended to the baseline (not modelled by Drizzle tables).
  lines.push("trigger:computer_sessions:computer_sessions_close_on_bot_unlink:close_bot_session_on_unlink");
  lines.push("function:close_bot_session_on_unlink:plpgsql");
  return lines.sort();
}

const CATALOG_QUERIES = {
  columns: `
    SELECT c.relname AS tbl, a.attname AS col,
           format_type(a.atttypid, a.atttypmod) AS typ,
           a.attnotnull AS notnull,
           pg_get_expr(d.adbin, d.adrelid) AS dflt
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE c.relkind = 'r'`,
  tables: `
    SELECT c.relname AS tbl FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE c.relkind = 'r'`,
  constraints: `
    SELECT con.conname AS name, con.contype AS typ, rel.relname AS tbl,
           con.convalidated AS validated,
           (SELECT string_agg(att.attname, ',' ORDER BY k.ord)
              FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum) AS cols,
           frel.relname AS ftbl,
           (SELECT string_agg(att.attname, ',' ORDER BY k.ord)
              FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute att ON att.attrelid = con.confrelid AND att.attnum = k.attnum) AS fcols,
           con.confdeltype AS deltype, con.confupdtype AS updtype,
           pg_get_constraintdef(con.oid) AS def
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = rel.relnamespace AND n.nspname = 'public'
    LEFT JOIN pg_class frel ON frel.oid = con.confrelid
    WHERE con.contype IN ('p','u','f','c')`,
  indexes: `
    SELECT ic.relname AS name, tc.relname AS tbl, i.indisunique AS uniq,
           am.amname AS method,
           pg_get_expr(i.indpred, i.indrelid) AS pred,
           pg_get_expr(i.indexprs, i.indrelid) AS exprs,
           i.indkey::text AS indkey, i.indoption::text AS indoption,
           (SELECT string_agg(att.attname, ',' ORDER BY k.ord)
              FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
              LEFT JOIN pg_attribute att ON att.attrelid = i.indrelid AND att.attnum = k.attnum) AS cols
    FROM pg_index i
    JOIN pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_class tc ON tc.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = tc.relnamespace AND n.nspname = 'public'
    JOIN pg_am am ON am.oid = ic.relam`,
  triggers: `
    SELECT t.tgname AS name, c.relname AS tbl, p.proname AS fn
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE NOT t.tgisinternal`,
  functions: `
    SELECT p.proname AS name, l.lanname AS lang
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
    JOIN pg_language l ON l.oid = p.prolang
    WHERE p.proname = 'close_bot_session_on_unlink'`,
};

const FK_ACTION = { a: "no action", r: "restrict", c: "cascade", n: "set null", d: "set default" };

export async function actualFingerprint(client) {
  const lines = [];
  for (const r of (await client.query(CATALOG_QUERIES.tables)).rows) {
    lines.push(`table:${r.tbl}`);
  }
  for (const r of (await client.query(CATALOG_QUERIES.columns)).rows) {
    lines.push(
      `column:${r.tbl}.${r.col}:${r.typ}:${r.notnull ? "notnull" : "null"}:${normalizeExpr(r.dflt ?? "")}`,
    );
  }
  for (const r of (await client.query(CATALOG_QUERIES.constraints)).rows) {
    if (r.typ === "p") lines.push(`pk:${r.tbl}:${r.cols}`);
    else if (r.typ === "u") lines.push(`unique:${r.tbl}:${r.name}:${r.cols}`);
    else if (r.typ === "f") {
      lines.push(
        `fk:${r.tbl}:${r.cols}->${r.ftbl}:${r.fcols}:delete=${FK_ACTION[r.deltype]}:update=${FK_ACTION[r.updtype]}:${r.validated ? "validated" : "notvalidated"}`,
      );
    } else if (r.typ === "c") {
      const expr = r.def.replace(/^CHECK\s*/i, "");
      lines.push(`check:${r.tbl}:${r.name}:${normalizeExpr(expr)}:${r.validated ? "validated" : "notvalidated"}`);
    }
  }
  for (const r of (await client.query(CATALOG_QUERIES.indexes)).rows) {
    const keys = r.indkey.trim().split(/\s+/).map(Number);
    const options = r.indoption.trim().split(/\s+/).map(Number);
    const colNames = (r.cols ?? "").split(",");
    // Expression keys (attnum 0) take their text from indexprs, in order.
    const exprParts = r.exprs ? splitTopLevel(r.exprs) : [];
    let exprIdx = 0;
    const cols = keys
      .map((attnum, i) => {
        const opt = options[i] ?? 0;
        const dir = opt & 1 ? "desc" : "asc";
        const nulls = opt & 2 ? "nullsfirst" : "nullslast";
        const name = attnum === 0 ? normalizeExpr(exprParts[exprIdx++] ?? "") : colNames[i];
        return `${name} ${dir} ${nulls}`;
      })
      .join(",");
    lines.push(
      `index:${r.name}:${r.tbl}:${r.uniq ? "unique" : "plain"}:${r.method}:${cols}:${normalizeExpr(r.pred ?? "")}`,
    );
  }
  for (const r of (await client.query(CATALOG_QUERIES.triggers)).rows) {
    lines.push(`trigger:${r.tbl}:${r.name}:${r.fn}`);
  }
  for (const r of (await client.query(CATALOG_QUERIES.functions)).rows) {
    lines.push(`function:${r.name}:${r.lang}`);
  }
  return lines.sort();
}

function splitTopLevel(s) {
  const parts = [];
  let depth = 0;
  let cur = "";
  let inStr = false;
  for (const ch of s) {
    if (ch === "'") inStr = !inStr;
    if (!inStr) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

export function diffFingerprints(expected, actual) {
  const exp = new Set(expected);
  const act = new Set(actual);
  return {
    missing: expected.filter((l) => !act.has(l)),
    extra: actual.filter((l) => !exp.has(l)),
  };
}

async function main() {
  const { entry, hash, snapshot } = loadBaseline();
  const expected = expectedFingerprint(snapshot);
  const fingerprintHash = sha256(expected.join("\n"));

  if (printExpected) {
    console.log(JSON.stringify({
      tag: entry.tag, journalWhen: entry.when, baselineSha256: hash,
      fingerprintSha256: fingerprintHash, fingerprintLines: expected.length,
      lines: expected,
    }, null, 2));
    return;
  }

  const url = process.env.ADOPT_DATABASE_URL || process.env.DATABASE_URL_UNPOOLED;
  if (!url) {
    throw new Error("Set ADOPT_DATABASE_URL or DATABASE_URL_UNPOOLED (direct, never pooled).");
  }
  const host = new URL(url).hostname;
  if (host.includes("-pooler")) {
    throw new Error(`Refusing pooled Neon host ${host}; use the direct connection.`);
  }
  if (!dryRun && process.env.PLUTAO_ADOPT_CONFIRM !== "adopt-baseline") {
    throw new Error("Refusing to write without PLUTAO_ADOPT_CONFIRM=adopt-baseline (or use --dry-run).");
  }

  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('plutao-drizzle-baseline-adoption'))",
    );

    const ledgerExists = (
      await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') AS reg")
    ).rows[0].reg;
    let rows = [];
    if (ledgerExists) {
      rows = (
        await client.query(
          "SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id",
        )
      ).rows;
    }

    if (rows.length > 0) {
      const first = rows[0];
      if (first.hash === hash && Number(first.created_at) === Number(entry.when)) {
        await client.query(dryRun ? "ROLLBACK" : "COMMIT");
        console.log(JSON.stringify({
          status: "already-adopted", tag: entry.tag, baselineSha256: hash,
          journalWhen: entry.when, fingerprintSha256: fingerprintHash,
          ledgerRows: rows.length, dryRun,
        }, null, 2));
        return;
      }
      await client.query("ROLLBACK");
      console.error(JSON.stringify({
        status: "ledger-mismatch", tag: entry.tag, baselineSha256: hash,
        journalWhen: entry.when,
        ledgerFirstRow: { hash: first.hash, created_at: Number(first.created_at) },
        ledgerRows: rows.length,
      }, null, 2));
      process.exitCode = 3;
      return;
    }

    const actual = await actualFingerprint(client);
    const { missing, extra } = diffFingerprints(expected, actual);
    if (missing.length || extra.length) {
      await client.query("ROLLBACK");
      console.error(JSON.stringify({
        status: "fingerprint-mismatch", tag: entry.tag, baselineSha256: hash,
        journalWhen: entry.when, fingerprintSha256: fingerprintHash,
        missing, extra,
      }, null, 2));
      process.exitCode = 2;
      return;
    }

    if (dryRun) {
      await client.query("ROLLBACK");
      console.log(JSON.stringify({
        status: "dry-run-ok", tag: entry.tag, baselineSha256: hash,
        journalWhen: entry.when, fingerprintSha256: fingerprintHash,
        fingerprintLines: expected.length, ledgerRows: 0, dryRun: true,
      }, null, 2));
      return;
    }

    await client.query("CREATE SCHEMA IF NOT EXISTS drizzle");
    await client.query(
      `CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
         id SERIAL PRIMARY KEY,
         hash text NOT NULL,
         created_at bigint
       )`,
    );
    if (process.env.PLUTAO_ADOPT_FAIL_AFTER_LEDGER_CREATE === "1") {
      throw new Error("injected failure after ledger creation (test only)");
    }
    await client.query(
      "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
      [hash, entry.when],
    );
    const stamped = (
      await client.query(
        "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id",
      )
    ).rows;
    if (stamped.length !== 1 || stamped[0].hash !== hash || Number(stamped[0].created_at) !== Number(entry.when)) {
      throw new Error("ledger verification failed inside adoption transaction");
    }
    await client.query("COMMIT");
    console.log(JSON.stringify({
      status: "adopted", tag: entry.tag, baselineSha256: hash,
      journalWhen: entry.when, fingerprintSha256: fingerprintHash,
      fingerprintLines: expected.length, ledgerRows: 1, dryRun: false,
    }, null, 2));
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch { /* already rolled back */ }
    throw err;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`adopt-baseline failed: ${err.message}`);
    process.exitCode = 1;
  });
}
