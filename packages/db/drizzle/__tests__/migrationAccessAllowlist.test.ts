/**
 * Migration 0001 (access allowlist) — contrato estrutural, sem banco.
 * A aplicação real segue o fluxo de baseline/migration aprovado à parte;
 * aqui garantimos que o artefato gerado cria as tabelas e semeia os dois
 * e-mails liberados de forma idempotente.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const baselineDir = path.resolve(__dirname, "../../drizzle-baseline");
const journal = JSON.parse(
  readFileSync(path.join(baselineDir, "meta/_journal.json"), "utf8")
);
const sql = readFileSync(
  path.join(baselineDir, "0001_access_allowlist.sql"),
  "utf8"
);
const snapshot = JSON.parse(
  readFileSync(path.join(baselineDir, "meta/0001_snapshot.json"), "utf8")
);

describe("migration 0001_access_allowlist", () => {
  it("está registrada no journal como idx 1, depois da baseline", () => {
    expect(journal.entries[0].tag).toBe("0000_plutao_baseline");
    expect(journal.entries[1]).toMatchObject({
      idx: 1,
      tag: "0001_access_allowlist",
      breakpoints: true,
    });
  });

  it("cria access_allowlist (email PK) e access_requests (email único)", () => {
    expect(sql).toContain('CREATE TABLE "access_allowlist"');
    expect(sql).toContain('"email" text PRIMARY KEY NOT NULL');
    expect(sql).toContain('CREATE TABLE "access_requests"');
    expect(sql).toContain(
      'CONSTRAINT "access_requests_email_key" UNIQUE("email")'
    );
    expect(sql).toContain('"status" text DEFAULT \'pending\' NOT NULL');
    expect(sql).toContain(
      'CREATE INDEX "access_requests_status_created_idx"'
    );
  });

  it("semeia só os dois e-mails liberados, idempotente via ON CONFLICT", () => {
    expect(sql).toContain(
      "INSERT INTO \"access_allowlist\" (\"email\", \"note\") VALUES " +
        "('jadielalves54@gmail.com', 'seed'), ('edilurdemaria8@gmail.com', 'seed') " +
        'ON CONFLICT ("email") DO NOTHING;'
    );
  });

  it("snapshot conhece as duas tabelas novas", () => {
    const tables = Object.keys(snapshot.tables ?? {});
    expect(tables).toContain("public.access_allowlist");
    expect(tables).toContain("public.access_requests");
  });
});
