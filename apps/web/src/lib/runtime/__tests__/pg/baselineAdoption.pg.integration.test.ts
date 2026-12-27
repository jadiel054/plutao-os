/**
 * Baseline adoption — end-to-end proof on real PostgreSQL.
 *
 * Simulates the production/clone shape (full baseline schema present, no
 * Drizzle ledger) and runs the exact operator command
 * (packages/db/scripts/adopt-baseline.mjs):
 *   empty schema refused -> baseline applied by the real Drizzle migrator ->
 *   ledger dropped (existing-schema shape) -> divergent schema refused ->
 *   injected mid-transaction failure leaves no partial ledger -> dry-run ->
 *   adoption stamps hash + journal timestamp without replaying DDL ->
 *   second run no-op -> second migration via the real Drizzle migrator ->
 *   adoption/migrator reruns no-op after schema evolution.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle, type NodePgClient } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const execFileAsync = promisify(execFile);
const RUN = process.env.RUN_PG_TESTS === "1" && Boolean(process.env.DATABASE_URL);
const d = RUN ? describe : describe.skip;

const DB_PKG = ((): string => {
  const candidates = [
    path.resolve(process.cwd(), "packages/db"),
    path.resolve(process.cwd(), "../../packages/db"),
  ];
  const found = candidates.find((p) => fs.existsSync(path.join(p, "drizzle-baseline")));
  if (!found) throw new Error(`packages/db não encontrado: ${candidates.join(", ")}`);
  return found;
})();

let admin: Pool;
let pool: Pool;
let dbUrl = "";
let dbName = "";

async function runAdopt(
  extraEnv: Record<string, string> = {},
  args: string[] = [],
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [path.join(DB_PKG, "scripts/adopt-baseline.mjs"), ...args],
      {
        env: {
          ...process.env,
          DATABASE_URL_UNPOOLED: dbUrl,
          PLUTAO_ADOPT_CONFIRM: "adopt-baseline",
          ...extraEnv,
        },
      },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

async function ledgerRows(): Promise<Array<{ hash: string; created_at: string }>> {
  const reg = await pool.query(
    "SELECT to_regclass('drizzle.__drizzle_migrations') AS reg",
  );
  if (!reg.rows[0].reg) return [];
  const rows = await pool.query(
    "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id",
  );
  return rows.rows;
}

d("baseline adoption (real PostgreSQL)", () => {
  beforeAll(async () => {
    const adminUrl = new URL(process.env.DATABASE_URL!);
    adminUrl.pathname = "/postgres";
    admin = new Pool({ connectionString: adminUrl.toString() });
    dbName = `plutao_adopt_${Math.random().toString(36).slice(2, 10)}`;
    await admin.query(`CREATE DATABASE "${dbName}"`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${dbName}`;
    dbUrl = url.toString();
    pool = new Pool({ connectionString: dbUrl });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    if (admin && dbName) {
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      await admin.end();
    }
  });

  it(
    "adopts an existing schema, then a second real migration, all idempotent",
    async () => {
      // 1. Empty schema: fingerprint mismatch, no ledger written.
      const empty = await runAdopt({}, ["--dry-run"]);
      expect(empty.code).toBe(2);
      expect(empty.stderr).toContain("fingerprint-mismatch");
      expect(await ledgerRows()).toEqual([]);

      // 2. Fresh schema via the real Drizzle migrator, BASELINE ONLY: the
      // production shape being simulated predates later migrations (e.g.
      // 0001_access_allowlist), so truncate the journal to its first entry.
      // Applying the whole folder would create post-baseline tables and the
      // adoption fingerprint (0000 snapshot) would rightly refuse it.
      const db = drizzle(pool as unknown as NodePgClient);
      const baselineOnly = fs.mkdtempSync(path.join(os.tmpdir(), "plutao-baseline-"));
      try {
        fs.cpSync(path.join(DB_PKG, "drizzle-baseline"), baselineOnly, {
          recursive: true,
        });
        const j = JSON.parse(
          fs.readFileSync(path.join(baselineOnly, "meta/_journal.json"), "utf8"),
        );
        j.entries = j.entries.slice(0, 1);
        fs.writeFileSync(
          path.join(baselineOnly, "meta/_journal.json"),
          JSON.stringify(j, null, 2) + "\n",
        );
        await migrate(db, { migrationsFolder: baselineOnly });
      } finally {
        fs.rmSync(baselineOnly, { recursive: true, force: true });
      }
      expect((await ledgerRows()).length).toBe(1);

      // 3. Existing-schema shape: schema present, ledger absent (production).
      await pool.query("DROP SCHEMA drizzle CASCADE");
      const tables = await pool.query(
        "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
      );
      expect(tables.rows[0].n).toBe(63);

      // 4. Divergence refused before any write; ledger stays absent.
      await pool.query("CREATE TABLE public.adopt_probe_extra (id int)");
      const mismatch = await runAdopt();
      expect(mismatch.code, mismatch.stderr).toBe(2);
      expect(mismatch.stderr).toContain("adopt_probe_extra");
      expect(await ledgerRows()).toEqual([]);
      await pool.query("DROP TABLE public.adopt_probe_extra");

      // 5. Injected failure after ledger creation rolls back completely.
      const failed = await runAdopt({ PLUTAO_ADOPT_FAIL_AFTER_LEDGER_CREATE: "1" });
      expect(failed.code, failed.stderr).toBe(1);
      expect(await ledgerRows()).toEqual([]);

      // 6. Dry-run verifies and writes nothing.
      const dry = await runAdopt({}, ["--dry-run"]);
      expect(dry.code, dry.stderr).toBe(0);
      expect(dry.stdout).toContain("dry-run-ok");
      expect(await ledgerRows()).toEqual([]);

      // 7. Adoption stamps exact hash + journal timestamp, no DDL replay.
      const journal = JSON.parse(
        fs.readFileSync(path.join(DB_PKG, "drizzle-baseline/meta/_journal.json"), "utf8"),
      );
      const entry = journal.entries[0];
      const sql = fs.readFileSync(
        path.join(DB_PKG, "drizzle-baseline", `${entry.tag}.sql`),
      );
      const expectedHash = createHash("sha256").update(sql).digest("hex");
      const adopted = await runAdopt();
      expect(adopted.code, adopted.stderr).toBe(0);
      expect(adopted.stdout).toContain('"status": "adopted"');
      expect(adopted.stdout).toContain(expectedHash);
      const rows = await ledgerRows();
      expect(rows.length).toBe(1);
      expect(rows[0].hash).toBe(expectedHash);
      expect(Number(rows[0].created_at)).toBe(entry.when);

      // 8. Second run is a no-op.
      const again = await runAdopt();
      expect(again.code).toBe(0);
      expect(again.stdout).toContain("already-adopted");
      expect((await ledgerRows()).length).toBe(1);

      // 9. Later migrations through the real Drizzle migrator: every journal
      // entry after the baseline (0001_access_allowlist today) plus a
      // synthetic smoke entry appended on top.
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plutao-adopt-"));
      try {
        fs.cpSync(path.join(DB_PKG, "drizzle-baseline"), tmp, { recursive: true });
        const j = JSON.parse(fs.readFileSync(path.join(tmp, "meta/_journal.json"), "utf8"));
        const idx = j.entries.length;
        const tag = `${String(idx).padStart(4, "0")}_smoke`;
        fs.writeFileSync(
          path.join(tmp, `${tag}.sql`),
          "CREATE TABLE public.baseline_smoke_probe (id uuid PRIMARY KEY DEFAULT gen_random_uuid());\n",
        );
        j.entries.push({
          idx,
          version: "7",
          when: Math.max(Date.now(), j.entries.at(-1).when + 1),
          tag,
          breakpoints: true,
        });
        fs.writeFileSync(path.join(tmp, "meta/_journal.json"), JSON.stringify(j, null, 2) + "\n");
        await migrate(db, { migrationsFolder: tmp });
        const probe = await pool.query(
          "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_name='baseline_smoke_probe'",
        );
        expect(probe.rows[0].n).toBe(1);
        // 0001 really applied on top of the adopted baseline, seed included.
        const seed = await pool.query(
          "SELECT count(*)::int AS n FROM public.access_allowlist",
        );
        expect(seed.rows[0].n).toBe(2);
        // 0002_indices_fk_redundantes really applied on top of
        // baseline+0001: created FK indexes exist in the catalog, the
        // strict-prefix redundants are gone, and the bot_* user_id
        // indexes (not a prefix of the bot_id index) survive.
        const idxRows = await pool.query(
          "SELECT indexname FROM pg_indexes WHERE schemaname='public'",
        );
        const indexNames = new Set(idxRows.rows.map((r) => r.indexname));
        for (const name of [
          "projects_user_id_idx",
          "missions_project_id_idx",
          "conversations_project_id_idx",
          "password_reset_tokens_user_id_idx",
          "mcp_auth_codes_user_id_idx",
          "artemis_tasks_gate_id_idx",
          "conversation_events_artifact_id_idx",
          "guest_sessions_converted_user_id_idx",
          "bot_credentials_bot_id_idx",
          "bot_mandates_bot_id_idx",
          "bot_workspace_files_user_id_idx",
          "bot_memories_user_id_idx",
          "bot_files_user_id_idx",
          "bot_skills_user_id_idx",
        ]) {
          expect(indexNames.has(name), name).toBe(true);
        }
        for (const name of [
          "consent_records_user_id_idx",
          "usage_counters_user_id_idx",
          "connectors_user_id_idx",
          "agent_experiences_user_id_idx",
        ]) {
          expect(indexNames.has(name), name).toBe(false);
        }
        // Ledger: adopted baseline + post-baseline entries + smoke.
        expect((await ledgerRows()).length).toBe(idx + 1);

        // 10. Reruns after evolution are no-ops on both sides.
        await migrate(db, { migrationsFolder: tmp });
        const after = await runAdopt();
        expect(after.code).toBe(0);
        expect(after.stdout).toContain("already-adopted");
        expect((await ledgerRows()).length).toBe(idx + 1);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
    180_000,
  );
});
