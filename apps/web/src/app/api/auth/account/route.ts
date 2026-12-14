import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { magicLinkTokens, users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { requireUser, AuthError } from "@/lib/auth/session";
import { clearSessionCookie } from "@/lib/auth/cookies";
import { buildDeleteAccountPlan, isDeleteAccountConfirmed } from "@/lib/auth/deleteAccount";

export const runtime = "nodejs";

/**
 * DELETE /api/auth/account — exclusão real da conta (fatia 7).
 *
 * Exige sessão + confirmação explícita `{ confirm: "EXCLUIR" }`. Apaga a
 * linha do usuário da SESSÃO (id nunca vem do corpo — isolamento) e o banco
 * cascateia conversas, missões, bots, conectores, cofre, sessões etc.
 * Tokens de magic link do e-mail também saem. Registros de auditoria e
 * faturamento ficam anonimizados pelo schema (SET NULL) — nomeado na UI.
 */
export async function DELETE(req: NextRequest) {
  try {
    const user = await requireUser();
    const body = await req.json().catch(() => null);
    if (!isDeleteAccountConfirmed(body)) {
      return NextResponse.json(
        { error: "Confirmação ausente: envie { confirm: \"EXCLUIR\" }." },
        { status: 400 }
      );
    }

    const plan = buildDeleteAccountPlan(user);
    const db = getDb();
    await db.delete(magicLinkTokens).where(eq(magicLinkTokens.email, plan.email));
    const deleted = await db
      .delete(users)
      .where(eq(users.id, plan.userId))
      .returning({ id: users.id });
    if (deleted.length === 0) {
      return NextResponse.json({ error: "Conta não encontrada." }, { status: 404 });
    }

    await clearSessionCookie();
    return NextResponse.json({ ok: true, deleted: true, retained: plan.retained });
  } catch (e) {
    if (e instanceof AuthError) {
      return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
    }
    console.error("[DELETE /api/auth/account]", e);
    return NextResponse.json({ error: "Falha ao excluir a conta." }, { status: 500 });
  }
}
