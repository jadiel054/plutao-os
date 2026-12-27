/**
 * Read-back do ledger — contrato unitário (sem banco).
 * A prova contra Postgres real roda no job integration do CI
 * (baselineAdoption) e, para produção/staging, pelo operador com
 * `node packages/db/scripts/verify-migration-ledger.mjs` (somente leitura).
 */
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs operator script, no type declarations
import { compareLedger, expectedLedgerEntries } from "../../scripts/verify-migration-ledger.mjs";

describe("verify-migration-ledger", () => {
  it("espera baseline + allowlist + índices do journal commitado, com hash real", () => {
    const expected = expectedLedgerEntries();
    expect(expected.map((e: { tag: string }) => e.tag)).toEqual([
      "0000_plutao_baseline",
      "0001_access_allowlist",
      "0002_indices_fk_redundantes",
    ]);
    for (const entry of expected) {
      expect(entry.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.when).toBeGreaterThan(0);
    }
  });

  it("ledger exato confere; linha extra futura não é divergência", () => {
    const expected = expectedLedgerEntries();
    const rows = expected.map((e: { hash: string; when: number }) => ({
      hash: e.hash,
      created_at: String(e.when),
    }));
    expect(compareLedger(expected, rows)).toMatchObject({
      ok: true,
      matched: [
        "0000_plutao_baseline",
        "0001_access_allowlist",
        "0002_indices_fk_redundantes",
      ],
      extraRows: 0,
    });
    expect(
      compareLedger(expected, [...rows, { hash: "f".repeat(64), created_at: "1" }]),
    ).toMatchObject({ ok: true, extraRows: 1 });
  });

  it("ledger ausente, curto ou com hash errado diverge nomeando a tag", () => {
    const expected = expectedLedgerEntries();
    expect(compareLedger(expected, null).ok).toBe(false);
    const short = compareLedger(expected, [
      { hash: expected[0].hash, created_at: expected[0].when },
    ]);
    expect(short.ok).toBe(false);
    expect(short.problems.join(" ")).toContain("0001_access_allowlist");
    expect(short.problems.join(" ")).toContain("0002_indices_fk_redundantes");
    const wrongHash = compareLedger(expected, [
      { hash: "0".repeat(64), created_at: expected[0].when },
      { hash: expected[1].hash, created_at: expected[1].when },
    ]);
    expect(wrongHash.ok).toBe(false);
    expect(wrongHash.problems.join(" ")).toContain("0000_plutao_baseline");
  });
});
