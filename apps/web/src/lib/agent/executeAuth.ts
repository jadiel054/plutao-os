import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { checkMcpRateLimit } from "@/lib/mcp/audit";

/**
 * Fail-closed quando AEGIS_API_KEY está ausente, comparação em tempo constante
 * e rate limit persistente. Compartilhado entre a rota de execução e a de
 * consulta de job para que ambas apliquem exatamente a mesma política.
 */
export function aegisKeyConfigured(): string | null {
  const expected = process.env.AEGIS_API_KEY;
  if (!expected || expected.length === 0) return null;
  return expected;
}

export function extractPresentedKey(request: Request): string {
  return (
    request.headers.get("x-api-key") ||
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    ""
  );
}

/** Constant-time compare; never throws on length mismatch. */
export function keyMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    const dummy = Buffer.alloc(b.length);
    timingSafeEqual(dummy, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

export function authorized(request: Request): "ok" | "missing_config" | "unauthorized" {
  const expected = aegisKeyConfigured();
  if (!expected) return "missing_config";
  const presented = extractPresentedKey(request);
  if (!keyMatches(presented, expected)) return "unauthorized";
  return "ok";
}

function rateLimitKey(request: Request): string {
  const presented = extractPresentedKey(request);
  if (presented) {
    return `aegis:execute:${createHash("sha256").update(presented).digest("hex").slice(0, 24)}`;
  }
  const fwd = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return `aegis:execute:ip:${fwd || "unknown"}`;
}

export async function enforceRateLimit(request: Request): Promise<NextResponse | null> {
  const result = await checkMcpRateLimit(rateLimitKey(request));
  if (result.ok) return null;
  return NextResponse.json(
    { success: false, error: "Rate limit exceeded", retry_after_sec: result.retryAfterSec },
    { status: 429, headers: { "Retry-After": String(result.retryAfterSec) } }
  );
}
