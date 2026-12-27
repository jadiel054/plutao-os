import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { consentRecords, users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import { setSessionCookie } from "@/lib/auth/cookies";
import { handleGuestMigrationOnAuth } from "@/lib/auth/guest";
import { CONSENT_POLICY_VERSION } from "@/lib/consent";
import { getClientIp } from "@/lib/auth/clientIp";
import { requestEmailCode } from "@/lib/auth/emailCode";
import {
  ACCESS_NOT_ALLOWED_CODE,
  ACCESS_NOT_ALLOWED_MESSAGE,
  isEmailAllowed,
  recordAccessRequest,
} from "@/lib/auth/access";

export const runtime = "nodejs";

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const name = body.name ? String(body.name).trim() : null;
    // Campo opcional para compatibilidade com clientes antigos; quando enviado,
    // precisa coincidir exatamente com a senha.
    const confirmPassword =
      body.confirmPassword === undefined || body.confirmPassword === null
        ? undefined
        : String(body.confirmPassword);
    if (body.termsAccepted !== true) {
      return NextResponse.json({ error: "Você precisa aceitar os Termos de Uso para criar a conta." }, { status: 400 });
    }

    if (!isValidEmail(email)) {
      return NextResponse.json({ error: "E-mail inválido" }, { status: 400 });
    }
    if (password.length < 8) {
      return NextResponse.json(
        { error: "Senha deve ter no mínimo 8 caracteres" },
        { status: 400 }
      );
    }
    if (confirmPassword !== undefined && confirmPassword !== password) {
      return NextResponse.json(
        { error: "As senhas não conferem" },
        { status: 400 }
      );
    }

    // Allowlist antes de qualquer insert/reenvio: sem liberação, nada é
    // criado — só o pedido de acesso fica registrado.
    if (!(await isEmailAllowed(email))) {
      await recordAccessRequest({
        email,
        name,
        source: "register",
        ip: getClientIp(req),
        userAgent: req.headers.get("user-agent"),
      });
      return NextResponse.json(
        { error: ACCESS_NOT_ALLOWED_MESSAGE, code: ACCESS_NOT_ALLOWED_CODE },
        { status: 403 }
      );
    }

    const db = getDb();
    const existing = await db
      .select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existing[0]) {
      // Conta criada e ainda não confirmada: reenvia o código em vez de
      // travar a pessoa num beco. Conta confirmada segue 409.
      if (!existing[0].emailVerifiedAt && existing[0].passwordHash) {
        const resent = await requestEmailCode({
          email,
          purpose: "confirm",
          ip: getClientIp(req),
        });
        if (resent !== "unavailable") {
          return NextResponse.json({ needsConfirmation: true, email });
        }
      }
      return NextResponse.json({ error: "E-mail já cadastrado" }, { status: 409 });
    }

    const passwordHash = hashPassword(password);
    const inserted = await db
      .insert(users)
      .values({ email, name, passwordHash })
      .returning({ id: users.id, email: users.email, name: users.name });

    const user = inserted[0];
    await db.insert(consentRecords).values({
      userId: user.id,
      scope: "terms_of_use",
      policyVersion: CONSENT_POLICY_VERSION,
      granted: true,
    });
    await handleGuestMigrationOnAuth(req, user.id);

    // Confirmação de e-mail de verdade: a sessão só nasce depois do
    // código certo. Sem a tabela da migration 0054, volta ao
    // comportamento anterior para não quebrar o cadastro.
    const codeResult = await requestEmailCode({
      email,
      purpose: "confirm",
      ip: getClientIp(req),
    });
    if (codeResult !== "unavailable") {
      return NextResponse.json({ needsConfirmation: true, email });
    }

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
    console.error("[auth/register]", e);
    return NextResponse.json({ error: "Falha no cadastro" }, { status: 500 });
  }
}
