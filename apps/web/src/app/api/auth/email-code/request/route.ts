import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth/clientIp";
import { isEmailCodePurpose, requestEmailCode } from "@/lib/auth/emailCode";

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
