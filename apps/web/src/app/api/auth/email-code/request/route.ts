import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/clientIp";
import { isEmailCodePurpose, requestEmailCode } from "@/lib/auth/emailCode";
import { AUTH_RATE_LIMIT_MESSAGE, consumeAuthRateLimit } from "@/lib/auth/rateLimit";
import { isEmailAllowed, recordAccessRequest } from "@/lib/auth/access";

export const runtime = "nodejs";

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const email = String(body.email ?? "").trim().toLowerCase();
    const purpose = body.purpose;

    if (!isValidEmail(email) || !isEmailCodePurpose(purpose)) {
      return NextResponse.json({ error: "Dados inválidos" }, { status: 400 });
    }

    // Rate limit por IP+conta antes de consultar existência: 429 genérico.
    // O limite interno de códigos enviados (emailCode) segue como 2ª camada.
    const decision = await consumeAuthRateLimit({
      action: "email-code-request",
      email,
      ip: getClientIp(req),
    });
    if (!decision.allowed) {
      return NextResponse.json(
        { error: AUTH_RATE_LIMIT_MESSAGE },
        { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } }
      );
    }

    // Allowlist silenciosa: sem liberação nenhum código sai, mas a
    // resposta é idêntica à de sucesso (não vira oráculo) e o pedido
    // de acesso fica registrado.
    if (!(await isEmailAllowed(email))) {
      await recordAccessRequest({
        email,
        source: "email-code",
        ip: getClientIp(req),
        userAgent: req.headers.get("user-agent"),
      });
      return NextResponse.json({
        message: "Se o e-mail estiver correto, um código de 6 dígitos foi enviado.",
      });
    }

    const result = await requestEmailCode({ email, purpose, ip: getClientIp(req) });
    if (result === "unavailable") {
      return NextResponse.json(
        { error: "Código por e-mail ainda não ativado. Use outro método de acesso." },
        { status: 503 }
      );
    }

    // Resposta sempre igual: nunca revela se o e-mail existe.
    return NextResponse.json({
      message: "Se o e-mail estiver correto, um código de 6 dígitos foi enviado.",
    });
  } catch (err) {
    console.error("[email-code/request] Unexpected error:", err);
    return NextResponse.json({ error: "Falha ao enviar o código" }, { status: 500 });
  }
}
