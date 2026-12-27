import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/clientIp";
import {
  isValidEmail,
  normalizeEmail,
  PASSWORD_RESET_GENERIC_MESSAGE,
  PASSWORD_RESET_RATE_LIMIT_MESSAGE,
  requestPasswordReset,
} from "@/lib/auth/passwordReset";
import { isEmailAllowed, recordAccessRequest } from "@/lib/auth/access";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Corpo da requisição inválido." },
      { status: 400 }
    );
  }

  const payload = (body ?? {}) as Record<string, unknown>;
  const email = normalizeEmail(String(payload.email ?? ""));

  if (!isValidEmail(email)) {
    // Formato inválido não revela existência de conta.
    return NextResponse.json({ error: "E-mail inválido." }, { status: 400 });
  }

  try {
    // Allowlist silenciosa: sem liberação nenhum código sai, a resposta
    // genérica é a mesma e o pedido de acesso fica registrado.
    if (!(await isEmailAllowed(email))) {
      await recordAccessRequest({
        email,
        source: "password",
        ip: getClientIp(req),
        userAgent: req.headers.get("user-agent"),
      });
      return NextResponse.json({ message: PASSWORD_RESET_GENERIC_MESSAGE });
    }

    const result = await requestPasswordReset({
      email,
      ip: getClientIp(req),
    });

    if (result.status === 429) {
      return NextResponse.json(
        {
          error: PASSWORD_RESET_RATE_LIMIT_MESSAGE,
          message: PASSWORD_RESET_GENERIC_MESSAGE,
        },
        {
          status: 429,
          headers: { "Retry-After": String(result.retryAfterSeconds) },
        }
      );
    }

    // Resposta idêntica para e-mail existente, inexistente ou falha de envio.
    return NextResponse.json({ message: PASSWORD_RESET_GENERIC_MESSAGE });
  } catch (error) {
    // Log sanitizado: sem e-mail, sem código e sem payload do banco.
    console.error(
      `[auth/password/request] Falha inesperada (${error instanceof Error ? error.name : "unknown"}).`
    );
    // Mantém a resposta genérica para não criar oráculo de existência/erro.
    return NextResponse.json({ message: PASSWORD_RESET_GENERIC_MESSAGE });
  }
}
