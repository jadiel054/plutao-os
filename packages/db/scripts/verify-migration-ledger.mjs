#!/usr/bin/env node
/**
 * Read-back SOMENTE-LEITURA do ledger de migrations (Frente C).
 *
 * Responde, com evidência do banco real, se o baseline adotado
 * (0000_plutao_baseline) e as migrations seguintes do journal
 * (0001_access_allowlist hoje) estão registrados em
 * `drizzle.__drizzle_migrations` com hash/timestamp exatos — sem
 * reconstruir histórico, sem aplicar nada, sem escrever nada.
 *
 * Segurança:
 *   - transação `BEGIN READ ONLY`, sempre `ROLLBACK`;
 *   - URL pooled (-pooler) recusada; a URL nunca é impressa;
 *   - saída JSON só com tags, hashes (já públicos no repo), contagens
 *     e nomes de objetos — nenhum dado de usuário, nenhum e-mail.
 *
 * Uso (operador, com a URL direta no ambiente — nunca em arquivo/chat):
 *   DATABASE_URL_UNPOOLED=... node packages/db/scripts/verify-migration-ledger.mjs
 *   # ou VERIFY_DATABASE_URL=... (staging/produção, leitura apenas)
 *
 * Exit: 0 = ledger confere com o journal inteiro;
 *       2 = divergência (ledger ausente/curto/hash ou timestamp errado,
 *           tabela da 0001 ausente, seed ausente);
 *       1 = erro de uso/conexão.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const baselineDir = path.join(here, "..", "drizzle-baseline");

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Entradas esperadas do journal com hash do SQL commitado. */
export function expectedLedgerEntries(dir = baselineDir) {
  const journal = JSON.parse(
    readFileSync(path.join(dir, "meta", "_journal.json"), "utf8"),
  );
  return journal.entries.map((entry) => ({
    idx: entry.idx,
    tag: entry.tag,
    when: Number(entry.when),
    hash: sha256(readFileSync(path.join(dir, `${entry.tag}.sql`))),
  }));
}

/**
 * Compara linhas reais do ledger com o esperado. Puro/testável.
 * Linhas a mais além do journal são reportadas, não são divergência
 * (migration futura já aplicada num banco à frente do checkout).
 */
export function compareLedger(expected, rows) {
  const problems = [];
  if (!rows) {
    return {
      ok: false,
      problems: ["ledger drizzle.__drizzle_migrations não existe"],
      matched: [],
      extraRows: 0,
    };
  }
  const matched = [];
  expected.forEach((exp, i) => {
    const row = rows[i];
    if (!row) {
      problems.push(`${exp.tag}: ausente no ledger (posição ${i})`);
      return;
    }
    if (row.hash !== exp.hash) {
      problems.push(`${exp.tag}: hash diverge do SQL commitado`);
      return;
    }
    if (Number(row.created_at) !== exp.when) {
      problems.push(`${exp.tag}: created_at diverge do journal`);
      return;
    }
    matched.push(exp.tag);
  });
  return {
    ok: problems.length === 0,
    problems,
    matched,
    extraRows: Math.max(0, rows.length - expected.length),
  };
}

async function main() {
  const url = process.env.VERIFY_DATABASE_URL || process.env.DATABASE_URL_UNPOOLED;
  if (!url) {
    throw new Error(
      "Set VERIFY_DATABASE_URL or DATABASE_URL_UNPOOLED (direct, never pooled). Read-only check; nothing was executed.",
    );
  }
  const host = new URL(url).hostname;
  if (host.includes("-pooler")) {
    throw new Error("Refusing pooled host; use the direct connection.");
  }

  const expected = expectedLedgerEntries();
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const ledgerExists = (
      await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') AS reg")
    ).rows[0].reg;
    let rows = null;
    if (ledgerExists) {
      rows = (
        await client.query(
          "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id",
        )
      ).rows;
    }
    const comparison = compareLedger(expected, rows);

    const objects = (
      await client.query(
        `SELECT
           to_regclass('public.access_allowlist') AS access_allowlist,
           to_regclass('public.access_requests') AS access_requests,
           (SELECT count(*)::int FROM information_schema.tables
             WHERE table_schema = 'public' AND table_type = 'BASE TABLE')
             AS public_tables`,
      )
    ).rows[0];

    let allowlistRows = null;
    if (objects.access_allowlist) {
      allowlistRows = (
        await client.query("SELECT count(*)::int AS n FROM public.access_allowlist")
      ).rows[0].n;
    }

    const problems = [...comparison.problems];
    if (!objects.access_allowlist) problems.push("tabela access_allowlist ausente");
    if (!objects.access_requests) problems.push("tabela access_requests ausente");
    if (objects.access_allowlist && allowlistRows === 0) {
      problems.push("access_allowlist vazia (seed da 0001 ausente)");
    }

    await client.query("ROLLBACK");
    const ok = problems.length === 0;
    console.log(
      JSON.stringify(
        {
          status: ok ? "ledger-verified" : "ledger-divergent",
          readOnly: true,
          expected: expected.map((e) => e.tag),
          matched: comparison.matched,
          extraLedgerRows: comparison.extraRows,
          publicTables: objects.public_tables,
          accessAllowlistRows: allowlistRows,
          problems,
        },
        null,
        2,
      ),
    );
    process.exitCode = ok ? 0 : 2;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* já revertido */
    }
    throw err;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`verify-migration-ledger failed: ${err.message}`);
    process.exitCode = 1;
  });
}
