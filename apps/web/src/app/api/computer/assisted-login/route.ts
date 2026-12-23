import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { conversations } from "@plutao/db";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db";
import { computerSessions } from "@/lib/computer/sessionManager";
import { attemptAssistedLogin } from "@/lib/chat/assistedLogin";
import { getLatestCheckpoint, resolveHumanIntervention } from "@/lib/chat/computerFlow";
import { resumeAfterHumanReturn } from "@/lib/chat/computerResume";
import { resolvePendingGate } from "@/lib/runs/gateView";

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
    conversationId?: unknown; botId?: unknown; credentialId?: unknown; username?: unknown;
    consent?: unknown; gateId?: unknown;
  };
  const conversationId = typeof body.conversationId === "string" ? body.conversationId : "";
  const requestedBotId = typeof body.botId === "string" && body.botId ? body.botId : null;
  if (!conversationId) {
    return NextResponse.json({ ok: false, message: "Conversa ausente." }, { status: 400 });
  }
  const rows = await getDb()
    .select({ id: conversations.id, botId: conversations.botId })
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, user.id)))
    .limit(1)
    .catch(() => []);
  if (!rows[0]) return NextResponse.json({ ok: false, message: "Conversa não encontrada." }, { status: 404 });
  // PR-4: botId sempre — corpo ou bot dono da conversa.
  const botId = requestedBotId ?? rows[0].botId ?? null;

  // Fatia B: gate por identidade ANTES de qualquer login assistido.
  // Gate manual_login pendente (ex.: Mercado Livre) recusa o assistido
  // com 409 nomeado — plataforma manual nunca automatiza sessão logada,
  // nem pelo card. Falha de leitura = 503 (falha fechada).
  let gateResolution: Awaited<ReturnType<typeof resolvePendingGate>>;
  try {
    gateResolution = await resolvePendingGate({
      conversationId,
      botId,
      userId: user.id,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        status: "gate_state_unavailable",
        message:
          "Não consegui ler o estado da espera de login agora — nenhum login foi tentado; tente de novo.",
      },
      { status: 503 }
    );
  }
  if (gateResolution.gate?.kind === "manual_login") {
    return NextResponse.json(
      {
        ok: false,
        status: "manual_login_gate",
        message:
          "Esta plataforma exige login manual direto no navegador, sem guardar nem automatizar a sessão — assuma o controle e faça o login você mesmo.",
      },
      { status: 409 }
    );
  }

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
    // PR-4: consentimento NÃO é sempre verdadeiro. Só vale o sim
    // explícito do card seguro para ESTE gate pendente, na MESMA
    // origem da página aberta. Sem isso, só mandato escopado autoriza.
    const consentNow =
      body.consent === true &&
      typeof body.gateId === "string" &&
      gateResolution.gate !== null &&
      body.gateId === gateResolution.gate.id &&
      gateResolution.gate.origin !== null &&
      (() => {
        try {
          return new URL(pageUrl).origin === new URL(gateResolution.gate.origin).origin;
        } catch {
          return false;
        }
      })();
    const outcome = await attemptAssistedLogin({
      userId: user.id,
      botId,
      session,
      pageUrl,
      consentNow,
      credentialId: typeof body.credentialId === "string" ? body.credentialId : null,
      username: typeof body.username === "string" ? body.username : null,
    });
    if (outcome.status !== "logged_in") {
      return NextResponse.json({ ok: false, status: outcome.status, message: outcome.detail });
    }
    const checkpoint = await getLatestCheckpoint(conversationId).catch(() => null);
    // Objetivo do run ativo tem prioridade sobre o checkpoint (Fatia B):
    // checkpoint velho de outro site nunca sequestra a retomada.
    const objective =
      gateResolution.run?.objective?.trim() || checkpoint?.objective?.trim() || "";
    try {
      await resolveHumanIntervention(
        conversationId,
        "login feito com o cofre pelo card seguro",
        {
          runId: gateResolution.run?.id ?? null,
          expectedGateId: gateResolution.gate?.id,
        }
      );
    } catch {
      // Falha fechada (Fatia A): login feito, mas o gate não fechou no
      // estado persistido — dizer isso em vez de fingir retomada.
      return NextResponse.json(
        {
          ok: false,
          status: "gate_record_failed",
          message:
            "Login feito com o cofre, mas não consegui registrar o fechamento do gate — tente de novo para retomar.",
        },
        { status: 503 }
      );
    }
    // Pós-login: prossegue SOZINHO a tarefa original até concluir —
    // lê a tela autenticada, clica/digita/navega e entrega evidência,
    // sem o Jadiel pedir de novo nem fazer manual.
    const resumed = await resumeAfterHumanReturn({
      userId: user.id,
      conversationId,
      context: objective
        ? `Login feito com sucesso. Continue agora, sem esperar novo pedido, a tarefa original: ${objective}. Leia a tela autenticada (kind read), identifique botões/campos, clique/digite/role/navegue e conclua com evidência.`
        : "Login feito com sucesso. Continue agora, sem esperar novo pedido, a tarefa original desta conversa até concluir: leia a tela autenticada (kind read), identifique botões/campos, clique/digite/role/navegue e conclua com evidência.",
      botId,
      // Identidade desta devolução (PR-2): gate resolvido acima vira
      // o claim estável resume:<gateId> da retomada.
      runId: gateResolution.run?.id ?? null,
      gateId: gateResolution.gate?.id ?? null,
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
