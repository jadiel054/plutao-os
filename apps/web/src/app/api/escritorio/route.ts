import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getOfficeOverview } from "@/lib/bots/office";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/escritorio — visão consolidada do Escritório Digital.
 * Tudo derivado de dados persistidos (agents, missions, bot_messages).
 * Falha de banco = 503 explícito (nunca equipe "vazia" falsa).
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  try {
    const overview = await getOfficeOverview(user.id);
    return NextResponse.json(overview, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[api/escritorio] overview falhou", err);
    return NextResponse.json(
      { error: "OVERVIEW_FAILED", message: "Falha ao carregar o escritório; tente novamente." },
      { status: 503 }
    );
  }
}
