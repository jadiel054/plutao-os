/**
 * 0044 — contrato estrutural da migration (sem banco).
 *
 * Garante no TEXTO do SQL o que a frente exige:
 *  1. Aditiva e idempotente: apenas CREATE TABLE/INDEX com IF NOT EXISTS;
 *     nenhuma operação destrutiva (DROP/ALTER) sobre estruturas existentes.
 *  2. Unicidade do conhecimento por (user_id, repo, path) — refresh
 *     incremental e sem duplicatas.
 *  3. FK com ON DELETE CASCADE para users (nenhum órfão após remoção de conta).
 *  4. Journal contém a 0044 na sequência correta.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  path.resolve(__dirname, "../0044_nix_self_knowledge.sql"),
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
  .filter(Boolean);

describe("migration 0044 — contrato estrutural", () => {
  it("cria apenas estruturas novas com IF NOT EXISTS (idempotente e aditiva)", () => {
    for (const statement of statements) {
      expect(statement).toMatch(/CREATE (TABLE|UNIQUE INDEX|INDEX) IF NOT EXISTS/);
      expect(statement).not.toMatch(/\bDROP\b/i);
      expect(statement).not.toMatch(/\bALTER TABLE\b/i);
      expect(statement).not.toMatch(/\bTRUNCATE\b/i);
      expect(statement).not.toMatch(/\bDELETE FROM\b/i);
    }
  });

  it("repo_knowledge é única por (user_id, repo, path) e tem FK cascade para users", () => {
    const table = statements.find((s) => s.includes('CREATE TABLE IF NOT EXISTS "repo_knowledge"'));
    expect(table).toBeDefined();
    expect(table).toContain('REFERENCES "users"("id") ON DELETE CASCADE');
    const unique = statements.find((s) => s.includes("repo_knowledge_user_repo_path_uidx"));
    expect(unique).toBeDefined();
    expect(unique).toContain('ON "repo_knowledge" ("user_id", "repo", "path")');
    expect(unique).toMatch(/CREATE UNIQUE INDEX/);
  });

  it("evolution_cycles registra status, step e FK cascade para users", () => {
    const table = statements.find((s) => s.includes('CREATE TABLE IF NOT EXISTS "evolution_cycles"'));
    expect(table).toBeDefined();
    expect(table).toContain('"status" text');
    expect(table).toContain('"step" integer');
    expect(table).toContain('REFERENCES "users"("id") ON DELETE CASCADE');
  });

  it("journal inclui a 0044 na sequência após a 0043", () => {
    const journal = JSON.parse(
      readFileSync(path.resolve(__dirname, "../meta/_journal.json"), "utf8")
    );
    const tags = journal.entries.map((e: { tag: string }) => e.tag);
    const idx43 = tags.indexOf("0043_session_authorized_generation");
    const idx44 = tags.indexOf("0044_nix_self_knowledge");
    expect(idx43).toBeGreaterThanOrEqual(0);
    expect(idx44).toBe(idx43 + 1);
    const idxs = journal.entries.map((e: { idx: number }) => e.idx);
    expect(idxs).toEqual([...idxs].sort((a: number, b: number) => a - b));
  });

  it("schema.ts declara as duas tabelas com os mesmos nomes", () => {
    const schema = readFileSync(path.resolve(__dirname, "../../src/schema.ts"), "utf8");
    expect(schema).toContain('pgTable(\n  "repo_knowledge"');
    expect(schema).toContain('pgTable(\n  "evolution_cycles"');
    expect(schema).toContain("repo_knowledge_user_repo_path_uidx");
  });
});
