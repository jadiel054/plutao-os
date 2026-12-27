import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { rateLimitBuckets, type Db } from "@plutao/db";
import { getDb } from "@/lib/db";

/**
 * Rate limit de autenticação por par IP+conta, conta e IP — janela fixa
 * persistida em `rate_limit_buckets` (migration 0022, já em produção; sem
 * migration nova). As chaves guardam só hash de e-mail/IP, e o consumo
 * acontece antes de qualquer consulta de existência da conta, então a
 * resposta 429 é idêntica para e-mail cadastrado ou não.
 */

export type RateLimitRule = { limit: number; windowMs: number };

export type RateLimitDecision = {
  allowed: boolean;
  retryAfterSeconds: number;
};

export interface RateLimiter {
  consume(
    entries: Array<{ key: string; rule: RateLimitRule }>,
    nowMs: number
  ): Promise<RateLimitDecision>;
}

/**
 * Janela fixa em memória. Ver docs/AUTH_RECOVERY.md para limitações em
 * ambientes serverless com múltiplas instâncias.
 */
export class FixedWindowRateLimiter implements RateLimiter {
  private buckets = new Map<string, number[]>();

  async consume(
    entries: Array<{ key: string; rule: RateLimitRule }>,
    nowMs: number
  ): Promise<RateLimitDecision> {
    let retryAfterMs = 0;

    for (const { key, rule } of entries) {
      const windowStart = nowMs - rule.windowMs;
      const hits = (this.buckets.get(key) ?? []).filter((t) => t > windowStart);
      this.buckets.set(key, hits);

      if (hits.length >= rule.limit) {
        const oldest = hits[hits.length - rule.limit] ?? hits[0];
        retryAfterMs = Math.max(
          retryAfterMs,
          oldest + rule.windowMs - nowMs
        );
      }
    }

    if (retryAfterMs > 0) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }

    for (const { key } of entries) {
      const hits = this.buckets.get(key) ?? [];
      hits.push(nowMs);
      this.buckets.set(key, hits);
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }

  reset(): void {
    this.buckets.clear();
  }
}

/**
 * Janela fixa persistida em `rate_limit_buckets` (mesma tabela usada pelo MCP).
 * Cada incremento é atômico no Neon, então o limite vale entre instâncias.
 */
export class PostgresFixedWindowRateLimiter implements RateLimiter {
  constructor(private readonly db: Db) {}

  async consume(
    entries: Array<{ key: string; rule: RateLimitRule }>,
    nowMs: number
  ): Promise<RateLimitDecision> {
    let retryAfterMs = 0;

    for (const { key, rule } of entries) {
      const now = new Date(nowMs);
      const windowStart = new Date(nowMs - rule.windowMs);
      const rows = await this.db
        .insert(rateLimitBuckets)
        .values({ key, windowStartedAt: now, hits: 1, updatedAt: now })
        .onConflictDoUpdate({
          target: rateLimitBuckets.key,
          set: {
            windowStartedAt: sql`CASE WHEN ${rateLimitBuckets.windowStartedAt} <= ${windowStart} THEN ${now} ELSE ${rateLimitBuckets.windowStartedAt} END`,
            hits: sql`CASE WHEN ${rateLimitBuckets.windowStartedAt} <= ${windowStart} THEN 1 ELSE ${rateLimitBuckets.hits} + 1 END`,
            updatedAt: now,
          },
        })
        .returning({
          windowStartedAt: rateLimitBuckets.windowStartedAt,
          hits: rateLimitBuckets.hits,
        });

      const bucket = rows[0];
      if (bucket && bucket.hits > rule.limit) {
        retryAfterMs = Math.max(
          retryAfterMs,
          bucket.windowStartedAt.getTime() + rule.windowMs - nowMs
        );
      }
    }

    if (retryAfterMs > 0) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export function hashRateLimitKey(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export const AUTH_RATE_LIMIT_MESSAGE =
  "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente.";

export const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export type AuthRateLimitAction =
  | "login-password"
  | "email-code-request"
  | "email-code-verify"
  | "magic-link-request"
  | "magic-link-verify";

/**
 * Limites por janela de 15 min. O par IP+conta é o freio principal de
 * força bruta; conta e IP têm tetos maiores para desacelerar ataque
 * distribuído/spam sem travar uso legítimo atrás de NAT compartilhado.
 * `magic-link-verify` não conhece a conta antes de ler o token (alta
 * entropia), então limita só por IP.
 */
export const AUTH_RATE_LIMITS: Record<
  AuthRateLimitAction,
  { pair: number; account: number; ip: number }
> = {
  "login-password": { pair: 10, account: 30, ip: 60 },
  "email-code-request": { pair: 5, account: 5, ip: 20 },
  "email-code-verify": { pair: 10, account: 20, ip: 50 },
  "magic-link-request": { pair: 5, account: 5, ip: 20 },
  "magic-link-verify": { pair: 0, account: 0, ip: 30 },
};

export async function consumeAuthRateLimit(input: {
  action: AuthRateLimitAction;
  /** E-mail submetido (normalizado aqui); omitir quando a conta é desconhecida. */
  email?: string | null;
  ip: string;
  limiter?: RateLimiter;
  nowMs?: number;
}): Promise<RateLimitDecision> {
  const limits = AUTH_RATE_LIMITS[input.action];
  const ipHash = hashRateLimitKey(input.ip || "unknown");
  const entries: Array<{ key: string; rule: RateLimitRule }> = [
    {
      key: `auth:${input.action}:ip:${ipHash}`,
      rule: { limit: limits.ip, windowMs: AUTH_RATE_LIMIT_WINDOW_MS },
    },
  ];

  const email = input.email?.trim().toLowerCase();
  if (email) {
    const accountHash = hashRateLimitKey(email);
    entries.push(
      {
        key: `auth:${input.action}:account:${accountHash}`,
        rule: { limit: limits.account, windowMs: AUTH_RATE_LIMIT_WINDOW_MS },
      },
      {
        key: `auth:${input.action}:pair:${hashRateLimitKey(`${email}|${input.ip || "unknown"}`)}`,
        rule: { limit: limits.pair, windowMs: AUTH_RATE_LIMIT_WINDOW_MS },
      }
    );
  }

  const limiter =
    input.limiter ?? new PostgresFixedWindowRateLimiter(getDb());
  return limiter.consume(entries, input.nowMs ?? Date.now());
}
