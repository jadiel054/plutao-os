import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { verifyPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import { setSessionCookie } from "@/lib/auth/cookies";
import { handleGuestMigrationOnAuth } from "@/lib/auth/guest";
import { getClientIp } from "@/lib/auth/clientIp";
import { AUTH_RATE_LIMIT_MESSAGE, consumeAuthRateLimit } from "@/lib/auth/rateLimit";
import { reportServerError } from "@/lib/observability/errorReporter";
import {
  ACCESS_NOT_ALLOWED_CODE,
  ACCESS_NOT_ALLOWED_MESSAGE,
  isEmailAllowed,
  recordAccessRequest,
} from "@/lib/auth/access";

/** Hash válido descartável: iguala o tempo de resposta quando a conta não existe. */
const DUMMY_PASSWORD_HASH = `scrypt$16384$8$1$${"00".repeat(16)}$${"00".repeat(64)}`;

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");

    if (!email || !password) {
      return NextResponse.json({ error: "Credenciais obrigatórias" }, { status: 400 });
    }

    // Rate limit por IP+conta antes de consultar a conta: 429 idêntico
    // exista ou não o e-mail.
    const decision = await consumeAuthRateLimit({
      action: "login-password",
      email,
      ip: getClientIp(req),
    });
    if (!decision.allowed) {
      return NextResponse.json(
        { error: AUTH_RATE_LIMIT_MESSAGE },
        { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } }
      );
    }

    const db = getDb();
    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    const user = rows[0];
    // verifyPassword roda mesmo sem conta/hash (contra hash descartável)
    // para não vazar existência pelo tempo de resposta.
    const passwordOk = verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !user.passwordHash || !passwordOk) {
      return NextResponse.json({ error: "E-mail ou senha inválidos" }, { status: 401 });
    }

    // Allowlist depois da senha conferida: quem acerta a senha mas não foi
    // liberado recebe o aviso (e vira pedido), sem sessão.
    if (!(await isEmailAllowed(user.email))) {
      await recordAccessRequest({
        email: user.email,
        source: "login",
        ip: getClientIp(req),
        userAgent: req.headers.get("user-agent"),
      });
      return NextResponse.json(
        { error: ACCESS_NOT_ALLOWED_MESSAGE, code: ACCESS_NOT_ALLOWED_CODE },
        { status: 403 }
      );
    }

    await handleGuestMigrationOnAuth(req, user.id);

    const { token, expiresAt } = await createSession({
      userId: user.id,
      userAgent: req.headers.get("user-agent"),
      ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    });
    await setSessionCookie(token, expiresAt);

    return NextResponse.json({
      user: { id: user.id, email: user.email, name: user.name },
    });
  } catch (e) {
    reportServerError("auth.login", e);
    return NextResponse.json({ error: "Falha no login" }, { status: 500 });
  }
}
