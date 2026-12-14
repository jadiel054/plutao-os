import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { liveAvailability } from "@/lib/voice/liveStatus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Estado do Live para o botão do compositor aparecer desabilitado com
 * motivo, em vez de falhar no clique. Nunca retorna chave, prefixo ou
 * nome de variável de ambiente.
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  return NextResponse.json(
    liveAvailability({
      NIX_REALTIME_API_KEY: process.env.NIX_REALTIME_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      MODEL_API_KEY: process.env.MODEL_API_KEY,
    }),
    { headers: { "Cache-Control": "no-store" } }
  );
}
