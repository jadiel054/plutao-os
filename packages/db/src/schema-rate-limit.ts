/** Persistent fixed-window rate-limit buckets for horizontally scaled runtimes. */
import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const rateLimitBuckets = pgTable("rate_limit_buckets", {
  key: text("key").primaryKey(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  hits: integer("hits").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("rate_limit_buckets_updated_idx").on(t.updatedAt)]);

export type RateLimitBucket = typeof rateLimitBuckets.$inferSelect;
