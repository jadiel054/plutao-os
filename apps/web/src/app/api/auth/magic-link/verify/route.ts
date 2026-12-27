import { NextRequest, NextResponse } from "next/server";
import { eq, and, gt, isNull, or } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { magicLinkTokens } from "@plutao/db";
import { getOrCreateUserByEmail } from "@/lib/auth/social";
import { createSession } from "@/lib/auth/session";
import { setSessionCookie } from "@/lib/auth/cookies";
import { handleGuestMigrationOnAuth } from "@/lib/auth/guest";
import { getClientIp } from "@/lib/auth/clientIp";
import { consumeAuthRateLimit } from "@/lib/auth/rateLimit";
import { storedTokenLookupValues } from "@/lib/auth/tokenHash";
import { isEmailAllowed, recordAccessRequest } from "@/lib/auth/access";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const baseUrl = process.env.APP_URL || req.nextUrl.origin;
  const token = req.nextUrl.searchParams.get("token");

  if (!token) {
    return NextResponse.redirect(`${baseUrl}/login?error=InvalidToken`);
  }

  try {
    // Conta desconhecida até ler o token: rate limit por IP, com o mesmo
    // redirect genérico de token inválido/expirado.
    const decision = await consumeAuthRateLimit({
      action: "magic-link-verify",
      ip: getClientIp(req),
    });
    if (!decision.allowed) {
      const res = NextResponse.redirect(`${baseUrl}/login?error=TokenExpiredOrUsed`);
      res.headers.set("Retry-After", String(decision.retryAfterSeconds));
      return res;
    }

    const db = getDb();
    const now = new Date();

    const rows = await db
      .select()
      .from(magicLinkTokens)
      .where(
        and(
          // Hash atual ou legado em claro (links emitidos antes do hash,
          // que expiram em 15 min).
          or(
            eq(magicLinkTokens.token, storedTokenLookupValues("magic-link", token)[0]),
            eq(magicLinkTokens.token, storedTokenLookupValues("magic-link", token)[1])
          ),
          isNull(magicLinkTokens.usedAt),
          gt(magicLinkTokens.expiresAt, now)
        )
      )
      .limit(1);

    const tokenRow = rows[0];

    if (!tokenRow) {
      return NextResponse.redirect(`${baseUrl}/login?error=TokenExpiredOrUsed`);
    }

    // Allowlist antes de consumir o token e de criar usuário/sessão.
    if (!(await isEmailAllowed(tokenRow.email))) {
      await recordAccessRequest({
        email: tokenRow.email,
        source: "magic-link",
        ip: getClientIp(req),
        userAgent: req.headers.get("user-agent"),
      });
      return NextResponse.redirect(`${baseUrl}/login?error=AccessNotAllowed`);
    }

    // Mark token as used
    await db
      .update(magicLinkTokens)
      .set({ usedAt: now })
      .where(eq(magicLinkTokens.id, tokenRow.id));

    // Get or create user by email
    const user = await getOrCreateUserByEmail(tokenRow.email);
    await handleGuestMigrationOnAuth(req, user.id);

    // Create session & cookie
    const { token: sessionToken, expiresAt } = await createSession({
      userId: user.id,
      userAgent: req.headers.get("user-agent"),
      ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    });

    const res = NextResponse.redirect(`${baseUrl}/chat`);
    await setSessionCookie(sessionToken, expiresAt);

    return res;
  } catch (err) {
    console.error("[magic-link/verify] Error:", err);
    return NextResponse.redirect(`${baseUrl}/login?error=MagicLinkVerificationFailed`);
  }
}
