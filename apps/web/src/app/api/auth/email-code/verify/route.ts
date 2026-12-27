import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { isEmailCodePurpose, verifyEmailCode } from "@/lib/auth/emailCode";
import { hashPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import { setSessionCookie } from "@/lib/auth/cookies";
import { handleGuestMigrationOnAuth } from "@/lib/auth/guest";
import { getClientIp } from "@/lib/auth/clientIp";
import { AUTH_RATE_LIMIT_MESSAGE, consumeAuthRateLimit } from "@/lib/auth/rateLimit";
import {
  ACCESS_NOT_ALLOWED_CODE,
  ACCESS_NOT_ALLOWED_MESSAGE,
  isEmailAllowed,
  recordAccessRequest,
} from "@/lib/auth/access";

export const runtime = "nodejs";

const ERROR_COPY = {
  invalid: "Código inválido. Confira e tente de novo.",
  expired: "Código expirado. Peça um novo código.",
  too_many_attempts: "Muitas tentativas. Peça um novo código.",
  unavailable: "Código por e-mail ainda não ativado. Use outro método de acesso.",
} as const;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const email = String(body.email ?? "").trim().toLowerCase();
    const code = String(body.code ?? "");
    const purpose = body.purpose;
    const newPassword =
      body.newPassword === undefined || body.newPassword === null
        ? undefined
        : String(body.newPassword);

    if (!email || !isEmailCodePurpose(purpose)) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }
    if (purpose === "recover" && newPassword !== undefined && newPassword.length < 8) {
      return NextResponse.json(
        { error: "Senha deve ter no mínimo 8 caracteres" },
        { status: 400 }
      );
    }

    // Rate limit por IP+conta antes de conferir o código: 429 genérico,
    // idêntico exista ou não a conta (tentativas por código seguem em emailCode).
    const decision = await consumeAuthRateLimit({
      action: "email-code-verify",
      email,
      ip: getClientIp(req),
    });
    if (!decision.allowed) {
      return NextResponse.json(
        { error: AUTH_RATE_LIMIT_MESSAGE },
        { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } }
      );
    }

    // Recuperação em dois passos: validar o código sem consumir, depois
    // consumir junto da nova senha.
    const intermediate = purpose === "recover" && newPassword === undefined;
    const result = await verifyEmailCode({
      email,
      purpose,
      code,
      consume: !intermediate,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: ERROR_COPY[result.reason] },
        { status: result.reason === "unavailable" ? 503 : 401 }
      );
    }
    // Allowlist com o código já conferido, antes de needsNewPassword e
    // de qualquer sessão/mudança de senha.
    if (!(await isEmailAllowed(result.email || email))) {
      await recordAccessRequest({
        email: result.email || email,
        source: "email-code",
        ip: getClientIp(req),
        userAgent: req.headers.get("user-agent"),
      });
      return NextResponse.json(
        { error: ACCESS_NOT_ALLOWED_MESSAGE, code: ACCESS_NOT_ALLOWED_CODE },
        { status: 403 }
      );
    }
    if (intermediate) {
      return NextResponse.json({ ok: true, needsNewPassword: true });
    }

    const db = getDb();
    if (purpose === "confirm" || purpose === "recover") {
      await db
        .update(users)
        .set({
          emailVerifiedAt: new Date(),
          ...(purpose === "recover" && newPassword
            ? { passwordHash: hashPassword(newPassword) }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, result.userId));
    }

    await handleGuestMigrationOnAuth(req, result.userId);
    const { token, expiresAt } = await createSession({
      userId: result.userId,
      userAgent: req.headers.get("user-agent"),
      ip: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    });
    await setSessionCookie(token, expiresAt);

    return NextResponse.json({
      user: { id: result.userId, email: result.email, name: result.name },
    });
  } catch (err) {
    console.error("[email-code/verify] Unexpected error:", err);
    return NextResponse.json({ error: "Falha ao verificar o código" }, { status: 500 });
  }
}
