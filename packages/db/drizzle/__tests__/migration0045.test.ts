/**
 * 0045 — contrato estrutural da migration (sem banco).
 *
 * Garante no TEXTO do SQL o que a frente exige:
 *  1. Aditiva e idempotente: apenas CREATE TABLE/INDEX com IF NOT EXISTS;
 *     nenhuma operação destrutiva sobre estruturas existentes.
 *  2. Cinco tabelas novas: repo_analysis, repo_scan_state, research_sessions,
 *     cron_cursors, supervision_actions.
 *  3. FK com ON DELETE CASCADE para users (isolamento e limpeza por conta).
 *  4. research_sessions NÃO tem índice único por pergunta — o histórico da
 *     mesma pergunta é o que permite detectar mudanças de tecnologia.
 *  5. Journal contém a 0045 na sequência correta após a 0044.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  path.resolve(__dirname, "../0045_nix_deep_knowledge.sql"),
  "utf8"
);
const statements = sql
  .split(";")
  .map((statement) =>
    statement
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .trim()
  )
  .filter(Boolean)
  .filter((statement) => statement.startsWith("CREATE"));

describe("migration 0045 — contrato estrutural", () => {
  it("cria apenas estruturas novas com IF NOT EXISTS (idempotente e aditiva)", () => {
    for (const statement of statements) {
      expect(statement).toMatch(/CREATE (TABLE|UNIQUE INDEX|INDEX) IF NOT EXISTS/);
      expect(statement).not.toMatch(/\bDROP\b/i);
      expect(statement).not.toMatch(/\bALTER TABLE\b/i);
      expect(statement).not.toMatch(/\bTRUNCATE\b/i);
      expect(statement).not.toMatch(/\bDELETE FROM\b/i);
    }
  });

  it("declara as cinco tabelas da frente de conhecimento profundo", () => {
    for (const table of [
      "repo_analysis",
      "repo_scan_state",
      "research_sessions",
      "cron_cursors",
      "supervision_actions",
    ]) {
      expect(
        statements.some((s) => s.includes(`CREATE TABLE IF NOT EXISTS "${table}"`))
      ).toBe(true);
    }
  });

  it("todas as tabelas têm FK cascade para users (nenhum órfão após remoção de conta)", () => {
    for (const table of [
      "repo_analysis",
      "repo_scan_state",
      "research_sessions",
      "cron_cursors",
      "supervision_actions",
    ]) {
      const created = statements.find((s) =>
        s.includes(`CREATE TABLE IF NOT EXISTS "${table}"`)
      );
      expect(created).toBeDefined();
      expect(created).toContain('REFERENCES "users"("id") ON DELETE CASCADE');
    }
  });

  it("repo_analysis é única por (user_id, repo, path) — base do refresh incremental", () => {
    const unique = statements.find((s) => s.includes("repo_analysis_user_repo_path_uidx"));
    expect(unique).toBeDefined();
    expect(unique).toMatch(/CREATE UNIQUE INDEX/);
    expect(unique).toContain('ON "repo_analysis" ("user_id", "repo", "path")');
  });

  it("research_sessions NÃO tem índice único por pergunta (histórico permite detecção de mudanças)", () => {
    const qhash = statements.find((s) => s.includes("research_sessions_user_qhash_idx"));
    expect(qhash).toBeDefined();
    expect(qhash).toMatch(/CREATE INDEX IF NOT EXISTS/);
    expect(qhash).not.toMatch(/CREATE UNIQUE INDEX/);
    expect(sql).not.toMatch(/research_sessions_user_qhash_uidx/);
  });

  it("cron_cursors é única por usuário (cursor de rodízio justa)", () => {
    const table = statements.find((s) =>
      s.includes('CREATE TABLE IF NOT EXISTS "cron_cursors"')
    );
    expect(table).toContain('"user_id" uuid NOT NULL UNIQUE');
  });

  it("cron_cursors tem LEASE atômico (lease_until + lease_owner) para exclusão múta real", () => {
    const table = statements.find((s) =>
      s.includes('CREATE TABLE IF NOT EXISTS "cron_cursors"')
    );
    expect(table).toContain('"lease_until" timestamp with time zone');
    expect(table).toContain('"lease_owner" text');
    const schema = readFileSync(path.resolve(__dirname, "../../src/schema.ts"), "utf8");
    expect(schema).toContain('leaseUntil: timestamp("lease_until", { withTimezone: true })');
    expect(schema).toContain('leaseOwner: text("lease_owner")');
  });

  it("repo_scan_state registra cobertura DETALHADA (partial/unsupported/skipped) — sem 100% artificial", () => {
    const table = statements.find((s) =>
      s.includes('CREATE TABLE IF NOT EXISTS "repo_scan_state"')
    );
    expect(table).toContain('"coverage_partial" integer NOT NULL DEFAULT 0');
    expect(table).toContain('"coverage_unsupported" integer NOT NULL DEFAULT 0');
    expect(table).toContain('"coverage_skipped" integer NOT NULL DEFAULT 0');
    const schema = readFileSync(path.resolve(__dirname, "../../src/schema.ts"), "utf8");
    for (const column of ["coveragePartial", "coverageUnsupported", "coverageSkipped"]) {
      expect(schema).toContain(column);
    }
  });

  it("supervision_actions registra attempt, decisão, causa e bot alvo (auditoria + backoff)", () => {
    const table = statements.find((s) =>
      s.includes('CREATE TABLE IF NOT EXISTS "supervision_actions"')
    );
    expect(table).toContain('"attempt" integer');
    expect(table).toContain('"decision" text');
    expect(table).toContain('"cause" text');
    expect(table).toContain('"target_bot_id" uuid');
  });

  it("journal inclui a 0045 na sequência após a 0044", () => {
    const journal = JSON.parse(
      readFileSync(path.resolve(__dirname, "../meta/_journal.json"), "utf8")
    );
    const tags = journal.entries.map((e: { tag: string }) => e.tag);
    const idx44 = tags.indexOf("0044_nix_self_knowledge");
    const idx45 = tags.indexOf("0045_nix_deep_knowledge");
    expect(idx44).toBeGreaterThanOrEqual(0);
    expect(idx45).toBe(idx44 + 1);
    const idxs = journal.entries.map((e: { idx: number }) => e.idx);
    expect(idxs).toEqual([...idxs].sort((a: number, b: number) => a - b));
  });

  it("schema.ts declara as cinco tabelas com os mesmos nomes", () => {
    const schema = readFileSync(path.resolve(__dirname, "../../src/schema.ts"), "utf8");
    for (const table of [
      "repo_analysis",
      "repo_scan_state",
      "research_sessions",
      "cron_cursors",
      "supervision_actions",
    ]) {
      expect(schema).toContain(`"${table}"`);
    }
    expect(schema).toContain("research_sessions_user_qhash_idx");
    expect(schema).not.toContain("research_sessions_user_qhash_uidx");
  });
});
