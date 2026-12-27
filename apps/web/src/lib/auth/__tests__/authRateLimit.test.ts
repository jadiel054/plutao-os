import { describe, expect, it, vi } from "vitest";
import {
  AUTH_RATE_LIMITS,
  consumeAuthRateLimit,
  FixedWindowRateLimiter,
  type RateLimiter,
} from "../rateLimit";

const NOW = 1_700_000_000_000;

describe("rate limit de autenticação (IP + conta)", () => {
  it("bloqueia o par IP+conta após o limite, sem bloquear outra conta/IP", async () => {
    const limiter = new FixedWindowRateLimiter();
    const limit = AUTH_RATE_LIMITS["login-password"].pair;
    for (let i = 0; i < limit; i++) {
      const decision = await consumeAuthRateLimit({
        action: "login-password",
        email: "Pessoa@Test.app",
        ip: "203.0.113.10",
        limiter,
        nowMs: NOW + i,
      });
      expect(decision.allowed).toBe(true);
    }
    const blocked = await consumeAuthRateLimit({
      action: "login-password",
      email: "pessoa@test.app",
      ip: "203.0.113.10",
      limiter,
      nowMs: NOW + limit,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Mesmo IP, outra conta: ainda passa (limite de IP é maior que o do par).
    const otherAccount = await consumeAuthRateLimit({
      action: "login-password",
      email: "outra@test.app",
      ip: "203.0.113.10",
      limiter,
      nowMs: NOW + limit,
    });
    expect(otherAccount.allowed).toBe(true);

    // Mesma conta, outro IP: ainda passa (limite da conta é maior que o do par).
    const otherIp = await consumeAuthRateLimit({
      action: "login-password",
      email: "pessoa@test.app",
      ip: "203.0.113.99",
      limiter,
      nowMs: NOW + limit,
    });
    expect(otherIp.allowed).toBe(true);
  });

  it("chaves não contêm e-mail nem IP em claro e cobrem par, conta e IP", async () => {
    const seen: string[] = [];
    const limiter: RateLimiter = {
      consume: vi.fn(async (entries: Array<{ key: string }>) => {
        seen.push(...entries.map((e) => e.key));
        return { allowed: true, retryAfterSeconds: 0 };
      }),
    };
    await consumeAuthRateLimit({
      action: "magic-link-request",
      email: "pessoa@test.app",
      ip: "203.0.113.10",
      limiter,
      nowMs: NOW,
    });
    expect(seen).toHaveLength(3);
    for (const key of seen) {
      expect(key).not.toContain("pessoa@test.app");
      expect(key).not.toContain("203.0.113.10");
    }
    expect(seen.some((k) => k.includes(":pair:"))).toBe(true);
    expect(seen.some((k) => k.includes(":account:"))).toBe(true);
    expect(seen.some((k) => k.includes(":ip:"))).toBe(true);
  });

  it("verify de magic link (sem conta conhecida) limita só por IP", async () => {
    const seen: string[] = [];
    const limiter: RateLimiter = {
      consume: vi.fn(async (entries: Array<{ key: string }>) => {
        seen.push(...entries.map((e) => e.key));
        return { allowed: true, retryAfterSeconds: 0 };
      }),
    };
    await consumeAuthRateLimit({
      action: "magic-link-verify",
      ip: "203.0.113.10",
      limiter,
      nowMs: NOW,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(":ip:");
    expect(seen[0]).not.toContain("203.0.113.10");
  });

  it("ações diferentes têm baldes separados", async () => {
    const limiter = new FixedWindowRateLimiter();
    const limit = AUTH_RATE_LIMITS["email-code-request"].pair;
    for (let i = 0; i < limit; i++) {
      await consumeAuthRateLimit({
        action: "email-code-request",
        email: "pessoa@test.app",
        ip: "203.0.113.10",
        limiter,
        nowMs: NOW + i,
      });
    }
    const blockedRequest = await consumeAuthRateLimit({
      action: "email-code-request",
      email: "pessoa@test.app",
      ip: "203.0.113.10",
      limiter,
      nowMs: NOW + limit,
    });
    expect(blockedRequest.allowed).toBe(false);
    const verifyStillAllowed = await consumeAuthRateLimit({
      action: "email-code-verify",
      email: "pessoa@test.app",
      ip: "203.0.113.10",
      limiter,
      nowMs: NOW + limit,
    });
    expect(verifyStillAllowed.allowed).toBe(true);
  });
});
