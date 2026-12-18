import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { conversations } from "@plutao/db";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { computerSessions } from "@/lib/computer/sessionManager";
import { attemptAssistedLogin } from "@/lib/chat/assistedLogin";
import { resolveHumanIntervention } from "@/lib/chat/computerFlow";
import { resumeAfterHumanReturn } from "@/lib/chat/computerResume";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/computer/assisted-login — F6: logo após salvar no card
 * seguro (consentimento agora), loga com o cofre server-side e retoma
 * a tarefa do checkpoint. Valor nunca volta na resposta.
 */
export async function POST(request: Request) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) return NextResponse.json({ ok: false, message: "Não autorizado" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as {
    conversationId?: unknown; botId?: unknown;
  };
  const conversationId = typeof body.conversationId === "string" ? body.conversationId : "";
  const botId = typeof body.botId === "string" && body.botId ? body.botId : null;
  if (!conversationId) {
    return NextResponse.json({ ok: false, message: "Conversa ausente." }, { status: 400 });
  }
  const rows = await getDb()
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, user.id)))
    .limit(1)
    .catch(() => []);
  if (!rows[0]) return NextResponse.json({ ok: false, message: "Conversa não encontrada." }, { status: 404 });

  const attached = await computerSessions.attachForAction(conversationId, user.id).catch(() => null);
  const session = attached ??
    (await computerSessions.ensureSession(conversationId, user.id).catch(() => null));
  if (!session) {
    return NextResponse.json({ ok: false, status: "no_session", message: "Sessão do navegador indisponível; login guardado no cofre." });
  }
  try {
    const info = session.refreshPageInfo ? await session.refreshPageInfo().catch(() => null) : null;
    const pageUrl = info?.pageUrl ?? session.snapshot().pageUrl ?? null;
    if (!pageUrl || pageUrl === "about:blank") {
      return NextResponse.json({ ok: false, status: "no_page", message: "Nenhuma página de login aberta; login guardado no cofre." });
    }
    const outcome = await attemptAssistedLogin({
      userId: user.id, botId, session, pageUrl, consentNow: true,
    });
    if (outcome.status !== "logged_in") {
      return NextResponse.json({ ok: false, status: outcome.status, message: outcome.detail });
    }
    await resolveHumanIntervention(conversationId, "login feito com o cofre pelo card seguro").catch(() => undefined);
    const resumed = await resumeAfterHumanReturn({
      userId: user.id,
      conversationId,
      context: "Login feito. Continue a tarefa do checkpoint.",
    }).catch(() => null);
    return NextResponse.json({
      ok: true,
      status: "logged_in",
      resumed: Boolean(resumed?.resumed),
      message: resumed?.resumed
        ? "Login feito com o cofre — tarefa retomada."
        : "Login feito com o cofre — sessão autenticada pronta para continuar.",
    });
  } finally {
    // Só o attach efêmero fecha (desanexa); sessão gerenciada fica viva.
    if (attached) await attached.close().catch(() => undefined);
  }
}
