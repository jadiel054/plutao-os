import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { listConversationSubagents } from "@/lib/chat/subagentActivityServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/conversations/:id/subagents — subagentes REAIS ajudando
 * nesta conversa (missões delegadas a bots), para os cartões vivos
 * do chat principal. Sem delegação, lista vazia: nenhum cartão é
 * inventado. Convidado não tem bots: 401, como o resto da rede interna.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  const { id } = await ctx.params;
  try {
    const subagents = await listConversationSubagents(user.id, id);
    if (subagents === null) {
      return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
    }
    return NextResponse.json(
      { subagents },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[GET /api/conversations/[id]/subagents]", err);
    return NextResponse.json(
      { error: "Não foi possível ler quem está ajudando nesta conversa agora." },
      { status: 503 }
    );
  }
}
