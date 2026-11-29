import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/clientIp";
import {
  PASSWORD_RESET_RATE_LIMIT_MESSAGE,
  PASSWORD_RESET_SUCCESS_MESSAGE,
  resetPassword,
} from "@/lib/auth/passwordReset";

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

  try {
    const result = await resetPassword({
      email: String(payload.email ?? ""),
      code: String(payload.code ?? ""),
      password: String(payload.password ?? ""),
      confirmPassword: String(payload.confirmPassword ?? ""),
      ip: getClientIp(req),
    });

    if (result.ok) {
      return NextResponse.json({ message: PASSWORD_RESET_SUCCESS_MESSAGE });
    }

    if (result.status === 429) {
      return NextResponse.json(
        { error: PASSWORD_RESET_RATE_LIMIT_MESSAGE },
        {
          status: 429,
          headers: { "Retry-After": String(result.retryAfterSeconds) },
        }
      );
    }

    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: result.status }
    );
  } catch (error) {
    console.error(
      `[auth/password/reset] Falha inesperada (${error instanceof Error ? error.name : "unknown"}).`
    );
    return NextResponse.json(
      { error: "Não foi possível redefinir a senha agora. Tente novamente." },
      { status: 500 }
    );
  }
}
