import { defineConfig } from "drizzle-kit";

/**
 * Generates a clean, standalone baseline artifact from every Drizzle schema
 * module. It intentionally writes outside the historical migration directory
 * and uses a dummy URL because generate is a schema-only operation.
 */
export default defineConfig({
  schema: "./src/schema*.ts",
  out: "./drizzle-baseline",
  dialect: "postgresql",
  dbCredentials: {
    url:
      process.env.DATABASE_URL_UNPOOLED ??
      process.env.DATABASE_URL ??
      "postgresql://baseline:baseline@127.0.0.1:5432/baseline",
  },
  verbose: true,
  strict: true,
});
