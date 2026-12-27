/**
 * MCP OAuth grants schema (migration 0009).
 * Separated to keep additive changes isolated.
 */
import {
  pgTable,
  text,
  timestamp,
  uuid,
  index,
  integer,
  primaryKey,
  check,
} from "drizzle-orm/pg-core";
import { users } from "./schema";
import { sql } from "drizzle-orm";

export const mcpOauthClients = pgTable(
  "mcp_oauth_clients",
  {
    clientId: text("client_id").primaryKey(),
    clientName: text("client_name"),
    redirectUris: text("redirect_uris").array().notNull(),
    grantTypes: text("grant_types").array().notNull(),
    responseTypes: text("response_types").array().notNull(),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method").notNull().default("none"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mcp_oauth_clients_created_at_idx").on(t.createdAt)]
);

export const mcpOauthRegistrationLimits = pgTable(
  "mcp_oauth_registration_limits",
  {
    ipHash: text("ip_hash").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(1),
  },
  (t) => [
    primaryKey({ name: "mcp_oauth_registration_limits_pkey", columns: [t.ipHash, t.windowStart] }),
    index("mcp_oauth_registration_limits_window_start_idx").on(t.windowStart),
    check("mcp_oauth_registration_limits_attempts_check", sql`${t.attempts} > 0`),
  ]
);

export const mcpOauthGrants = pgTable(
  "mcp_oauth_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    scope: text("scope").notNull().default("mcp:read"),
    writeConsentedAt: timestamp("write_consented_at", { withTimezone: true }),
    refreshTokenHash: text("refresh_token_hash"),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("mcp_oauth_grants_user_id_idx").on(t.userId),
    index("mcp_oauth_grants_client_id_idx").on(t.clientId),
    index("mcp_oauth_grants_refresh_hash_idx")
      .on(t.refreshTokenHash)
      .where(sql`refresh_token_hash IS NOT NULL`),
  ]
);

export const mcpAuthCodes = pgTable(
  "mcp_auth_codes",
  {
    jti: text("jti").primaryKey(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => mcpOauthGrants.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    scope: text("scope").notNull().default("mcp:read"),
    codeChallenge: text("code_challenge").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("mcp_auth_codes_grant_id_idx").on(t.grantId),
    index("mcp_auth_codes_expires_at_idx").on(t.expiresAt),
    index("mcp_auth_codes_user_id_idx").on(t.userId),
  ]
);
