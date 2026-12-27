import { NextResponse } from "next/server";
import {
  ACCESS_NOT_ALLOWED_CODE,
  ACCESS_NOT_ALLOWED_MESSAGE,
} from "@/lib/auth/access";

export const runtime = "nodejs";

/**
 * Acesso só por allowlist: sessão de convidado não existe mais.
 * A rota continua respondendo (403) para clientes antigos não quebrarem
 * com 404 — e nenhuma sessão guest nova é criada.
 */
export async function POST() {
  return NextResponse.json(
    { error: ACCESS_NOT_ALLOWED_MESSAGE, code: ACCESS_NOT_ALLOWED_CODE },
    { status: 403 }
  );
}
