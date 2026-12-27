/**
 * Allowlist de acesso ao Plutão (fail-closed).
 *
 * `access_allowlist`: e-mails liberados a entrar. Os dois e-mails seed
 * também vivem como constante em `apps/web/src/lib/auth/access.ts`, para
 * nunca trancar o dono se esta tabela ainda não existir (migration não
 * aplicada) — a tabela é a fonte para liberar os demais.
 *
 * `access_requests`: pedidos de quem tentou entrar sem liberação, um por
 * e-mail (upsert), para avisar por e-mail quando o acesso for liberado.
 */
import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const accessAllowlist = pgTable("access_allowlist", {
  email: text("email").primaryKey(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const accessRequests = pgTable(
  "access_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull().unique("access_requests_email_key"),
    name: text("name"),
    /** Origem da tentativa: register | login | email-code | magic-link | google | github | mobile | password. */
    source: text("source"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    /** pending = aguardando liberação; notified = avisado por e-mail. */
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("access_requests_status_created_idx").on(t.status, t.createdAt)]
);

export type AccessAllowlistEntry = typeof accessAllowlist.$inferSelect;
export type AccessRequest = typeof accessRequests.$inferSelect;
