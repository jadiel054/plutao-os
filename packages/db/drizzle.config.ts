import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit config — Plutão (future migrations).
 *
 * New migrations are generated into ./drizzle-baseline, on top of the
 * adopted 0000_plutao_baseline. The historical ./drizzle chain (55 journal
 * entries, idx 0-54, through 0059) is a non-executable archive: it was
 * applied physically without a ledger and must never be replayed.
 *
 * Production `migrate` stays fail-closed (see package.json) until the
 * baseline adoption (scripts/adopt-baseline.mjs) is proven and explicitly
 * approved for the production window. Use DATABASE_URL_UNPOOLED (direct),
 * never the pooled URL, for any migration command.
 */
export default defineConfig({
  schema: "./src/schema*.ts",
  out: "./drizzle-baseline",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL_UNPOOLED || "",
  },
  verbose: true,
  strict: true,
});
