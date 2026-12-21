/**
 * Baseline adoption command — unit contract (no database).
 * The end-to-end proof (adopt -> second real Drizzle migration -> no-op ->
 * mismatch/failure leaves no partial ledger) runs in the DB Baseline
 * Generation workflow against PostgreSQL 17, and on the Neon safety clone.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs operator script, no type declarations
import { diffFingerprints, expectedFingerprint, normalizeExpr } from "../../scripts/adopt-baseline.mjs";

const baselineDir = path.resolve(__dirname, "../../drizzle-baseline");
const journal = JSON.parse(
  readFileSync(path.join(baselineDir, "meta/_journal.json"), "utf8"),
);
const snapshot = JSON.parse(
  readFileSync(path.join(baselineDir, "meta/0000_snapshot.json"), "utf8"),
);

describe("adopt-baseline fingerprint", () => {
  it("derives the verified production inventory from the snapshot", () => {
    const lines: string[] = expectedFingerprint(snapshot);
    const count = (prefix: string) =>
      lines.filter((l) => l.startsWith(prefix)).length;
    expect(count("table:")).toBe(63);
    expect(count("column:")).toBe(712);
    expect(count("pk:")).toBe(62);
    expect(count("unique:")).toBe(12);
    expect(count("fk:")).toBe(77);
    expect(count("check:")).toBe(9);
    expect(count("index:")).toBe(218);
    expect(count("trigger:")).toBe(1);
    expect(count("function:")).toBe(1);
  });

  it("hashes the exact baseline SQL recorded in the journal", () => {
    const entry = journal.entries[0];
    expect(entry.tag).toBe("0000_plutao_baseline");
    const sql = readFileSync(path.join(baselineDir, `${entry.tag}.sql`));
    const hash = createHash("sha256").update(sql).digest("hex");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.when).toBeGreaterThan(0);
    // Custom trigger SQL is part of the stamped baseline, not an afterthought.
    expect(sql.toString("utf8")).toContain(
      "CREATE TRIGGER computer_sessions_close_on_bot_unlink",
    );
  });

  it("normalizes catalog spellings of the same expression", () => {
    expect(normalizeExpr(`"runs"."status" IN ('queued','running')`)).toBe(
      normalizeExpr(
        "((status)::text = ANY (ARRAY['queued'::text,'running'::text]))",
      ),
    );
    expect(normalizeExpr(`"status" NOT IN ('completed','failed')`)).toBe(
      normalizeExpr(
        "((status)::text <> ALL (ARRAY['completed'::text,'failed'::text]))",
      ),
    );
    expect(normalizeExpr("'pending'")).toBe(normalizeExpr("'pending'::text"));
    expect(normalizeExpr("(1)")).toBe(normalizeExpr("1"));
  });

  it("diff reports missing and extra objects by name", () => {
    const diff = diffFingerprints(
      ["table:a", "table:b"],
      ["table:a", "table:c"],
    );
    expect(diff.missing).toEqual(["table:b"]);
    expect(diff.extra).toEqual(["table:c"]);
  });
});
