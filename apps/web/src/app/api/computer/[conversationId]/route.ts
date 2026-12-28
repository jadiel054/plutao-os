import { NextRequest, NextResponse, after } from "next/server";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { checkConversationOwnership } from "@/app/api/conversations/[id]/route";
import {
  emitComputerState,
  getComputerController,
  releaseComputerControl,
  takeComputerControl,
} from "@/lib/chat/computer";
import {
  resolveHumanIntervention,
} from "@/lib/chat/computerFlow";
import { previewBrowserHandoff, resumeAfterHumanReturn } from "@/lib/chat/computerResume";
import { computerSessions } from "@/lib/computer/sessionManager";
import type { DurableControllerState } from "@/lib/computer/sessionManager";
import { PersistenceUnavailableError } from "@/lib/computer/store";
import { recordTakeoverForConversation } from "@/lib/runs/runRecorder";
import { pendingGateToDto, resolvePendingGate } from "@/lib/runs/gateView";
import { verifyLoggedIn } from "@/lib/chat/verifyLoggedIn";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A retomada do agente roda nesta requisição (modelo + navegador).
export const maxDuration = 300;

/**
 * GET /api/computer/:conversationId — estado do controle da máquina.
 * POST /api/computer/:conversationId — assume ou devolve o controle.
 *
 * A troca exige CAS EXCLUSIVO no plano durável (store) SEMPRE que existir
 * sessão real — com canal local ou em outra instância Vercel. O evento do
 * computador é apenas o registro observável no Chat — NÃO é a garantia de
 * exclusividade.
 *
 * FONTE DA VERDADE (auditoria): controle de sessão REAL é decidido SEMPRE
 * pelo estado PERSISTIDO — `agent` (confirmado), `human` (confirmado) ou
 * `unknown` (NÃO confirmado). `unknown` NUNCA cai para o snapshot local:
 * sem confirmação durável, nenhum lado envia comandos.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  const { conversationId } = await params;
  const check = await checkConversationOwnership(conversationId, user.id);
  if (check.status === 404) {
    return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
  }
  const session = computerSessions.activeFor(conversationId, user.id);
  let durable: DurableControllerState;
  try {
    durable = await computerSessions.durableControllerState(conversationId, user.id);
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) return persistenceUnavailable();
    throw error;
  }
  // Sessão real → estado persistido prevalece sobre snapshot local. Sem
  // registro durável legível: `unknown` quando existe canal local (a UI não
  // envia input sem confirmação); só quando NÃO há máquina real a conversa
  // usa o estado legado por eventos.
  const controller =
    durable !== "unknown"
      ? durable
      : session
        ? ("unknown" as const)
        : await getComputerController(conversationId);
  // Prévia do handoff: a tela sabe se devolver o controle já faz o agente
  // prosseguir com contexto ou se precisa perguntar (balão) antes.
  // ?contexto=nenhum = seletor em "Nova conversa Navegador" (sem seleção):
  // nunca reusar o contexto vinculado à sessão. ?contexto=<id> = conversa
  // selecionada no seletor (precisa ser do usuário).
  const contextoParam = req.nextUrl.searchParams.get("contexto");
  let contextConversationId: string | null | undefined;
  if (contextoParam === "nenhum") contextConversationId = null;
  else if (contextoParam) {
    const ctxCheck = await checkConversationOwnership(contextoParam, user.id);
    if (ctxCheck.status === 404) {
      return NextResponse.json({ error: "Conversa de contexto não encontrada" }, { status: 404 });
    }
    contextConversationId = contextoParam;
  }
  const handoff = await previewBrowserHandoff(conversationId, contextConversationId).catch(() => null);
  return NextResponse.json({
    controller,
    handoff,
    remoteSession: session
      ? {
          status: session.snapshot().status,
          controller,
          leaseExpiresAt: session.snapshot().leaseExpiresAt,
        }
      : null,
  });
}

function persistenceUnavailable() {
  return NextResponse.json(
    {
      error: "PERSISTENCE_UNAVAILABLE",
      message: "Control plane durável indisponível — coordenação de controle não pode ser garantida.",
    },
    { status: 503 }
  );
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ conversationId: string }> }
) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  const { conversationId } = await params;
  const check = await checkConversationOwnership(conversationId, user.id);
  if (check.status === 404) {
    return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
  }

  let body: {
    action?: unknown;
    context?: unknown;
    contextConversationId?: unknown;
    gateOutcome?: unknown;
    botId?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  if (body.action !== "takeover" && body.action !== "release") {
    return NextResponse.json(
      { error: "Use action: takeover | release" },
      { status: 400 }
    );
  }
  // Fatia B/D: devolução pode MANTER a espera de login pendente
  // (gateOutcome:"keep" — devolveu o controle sem concluir o login:
  // espera não resolve, tarefa não retoma, card continua).
  // "resolved" só explícito (diálogo do card de intervenção).
  // Ausente com espera pendente = "keep" (padrão seguro da Fatia D:
  // botão genérico de devolver nunca resolve login em silêncio —
  // bateria C tinha 4 botões com 3 semânticas). Ausente sem espera
  // = "resolved" (retoma a tarefa).
  if (
    body.gateOutcome !== undefined &&
    body.gateOutcome !== "resolved" &&
    body.gateOutcome !== "keep"
  ) {
    return NextResponse.json(
      { error: "Use gateOutcome: resolved | keep" },
      { status: 400 }
    );
  }
  // PR-4: botId sempre — corpo ou bot dono da conversa (principal,
  // sala e tela do navegador resolvem o mesmo gate/run).
  const botId =
    typeof body.botId === "string" && body.botId.trim()
      ? body.botId.trim()
      : (check.conversation?.botId ?? null);
  let gateOutcome: "resolved" | "keep" =
    body.action === "release" && body.gateOutcome === "keep"
      ? "keep"
      : "resolved";
  if (body.action === "release" && body.gateOutcome === undefined) {
    try {
      const pending = await resolvePendingGate({
        conversationId,
        botId,
        userId: user.id,
      });
      if (pending.gate) gateOutcome = "keep";
    } catch {
      // Não deu para ler a espera: padrão seguro é manter, nunca
      // resolver em silêncio. O controle ainda é devolvido.
      gateOutcome = "keep";
    }
  }
  const context: string | null =
    body.action === "release" && typeof body.context === "string" && body.context.trim()
      ? body.context.trim().slice(0, 2000)
      : null;
  // Seleção do seletor de contexto: null explícito = sem seleção (balão);
  // string = conversa escolhida (validada como do usuário); ausente = legado.
  let contextConversationId: string | null | undefined;
  if (body.action === "release" && "contextConversationId" in body) {
    if (body.contextConversationId === null) {
      contextConversationId = null;
    } else if (typeof body.contextConversationId === "string" && body.contextConversationId) {
      const ctxCheck = await checkConversationOwnership(body.contextConversationId, user.id);
      if (ctxCheck.status === 404) {
        return NextResponse.json({ error: "Conversa de contexto não encontrada" }, { status: 404 });
      }
      contextConversationId = body.contextConversationId;
    }
  }

  // CAS DURÁVEL SEMPRE que exista sessão real (qualquer instância): o evento
  // de conversa NÃO substitui o CAS do banco — ele só registra no histórico.
  // Sem sessão real, mantemos a coordenação por eventos (estado sem máquina).
  let cas: Awaited<ReturnType<typeof computerSessions.takeHumanControl>>;
  try {
    cas =
      body.action === "takeover"
        ? await computerSessions.takeHumanControl(conversationId, user.id)
        : await computerSessions.releaseToAgent(conversationId, user.id);
  } catch (error) {
    if (error instanceof PersistenceUnavailableError) return persistenceUnavailable();
    throw error;
  }
  if (!cas.ok && cas.reason === "SESSION_NOT_FOUND" && body.action === "takeover") {
    // Sessão caiu depois do card: reabrir uma vez e assumir nela —
    // "assumir" nunca aponta para navegador inexistente.
    const reopened = await computerSessions
      .ensureSession(conversationId, user.id)
      .catch(() => null);
    if (reopened) {
      cas = await computerSessions.takeHumanControl(conversationId, user.id);
    }
  }
  if (!cas.ok && cas.reason === "SESSION_NOT_FOUND") {
    // PR-4: sem sessão real não há controle para assumir/devolver —
    // sucesso fantasma por evento acabou; recusa nomeada.
    return NextResponse.json(
      {
        error: "SESSION_NOT_FOUND",
        message:
          body.action === "takeover"
            ? "Nenhum navegador ativo nesta conversa para assumir — peça ao agente para abrir o site primeiro."
            : "Nenhum navegador ativo nesta conversa para devolver — nada foi retomado.",
        controller: cas.controller,
      },
      { status: 409 }
    );
  }
  if (!cas.ok) {
    const inflight = cas.reason === "ACTION_INFLIGHT";
    return NextResponse.json(
      {
        error: inflight ? "ACTION_INFLIGHT" : "CONTROL_CONFLICT",
        message: inflight
          ? "Ainda há uma ação do usuário em andamento — aguarde para devolver o controle."
          : body.action === "takeover"
            ? "Outro controle já está ativo — não há simultaneidade."
            : "O controle já está com o agente.",
        controller: cas.controller,
      },
      { status: 409 }
    );
  }

  const controller = cas.ok
      ? body.action === "takeover"
        ? await takeComputerControl(conversationId)
        : await releaseComputerControl(conversationId)
      : cas.controller;

  await emitComputerState(
    conversationId,
    controller === "human"
      ? "human_control"
      : gateOutcome === "keep"
        ? "waiting_human"
        : "working",
    controller === "human"
      ? "usuário assumiu o controle (mouse e teclado dele)"
      : gateOutcome === "keep"
        ? "controle devolvido — login ainda aguardando você"
        : "controle devolvido ao agente",
    gateOutcome === "keep" ? { gateKept: true } : undefined
  );

  // Fatia A: takeover/devolução como transição do run (gate pendente
  // NÃO é apagado pelo takeover). O CAS durável já mudou o controller;
  // falha de registro é visível (503), nunca silenciosa.
  try {
    await recordTakeoverForConversation({
      conversationId,
      started: body.action === "takeover",
      botId,
      userId: user.id,
    });
  } catch {
    return NextResponse.json(
      {
        error: "RUN_STATE_UNAVAILABLE",
        message:
          "O controle mudou, mas não consegui registrar a transição no estado da missão — tente de novo.",
        controller,
      },
      { status: 503 }
    );
  }

  if (body.action === "release") {
    // Fatia B: gate por identidade (conversa, fallback bot), com lazy
    // expiry. Falha de leitura = 503 nomeado e NENHUMA retomada —
    // nunca retomar por cima de uma espera que não deu para ler.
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
          error: "RUN_STATE_UNAVAILABLE",
          message:
            "O controle foi devolvido, mas não consegui ler o estado da espera de login — a tarefa não foi retomada; tente de novo.",
          controller,
        },
        { status: 503 }
      );
    }
    if (gateOutcome === "keep") {
      // Devolveu sem concluir o login: gate segue pendente (card
      // continua por identidade), checkpoint não resolve e a tarefa
      // NÃO retoma. Só o card/login ou um pedido novo destrava.
      const dto = pendingGateToDto(gateResolution);
      return NextResponse.json({
        controller,
        gateOutcome,
        gate: dto.gate,
        run: dto.run,
        resume: {
          resumed: false,
          reason: "gate_kept",
          detail:
            "Controle devolvido com o login ainda pendente — a tarefa continua esperando você no card.",
        },
        checkpoint: { saved: false, reason: "gate_kept" },
      });
    }
    // PR-4: devolução "resolvida" de gate de login só fecha a espera
    // com verificação real da tela. Ainda em login/inconclusivo =
    // espera mantida (equivalente ao keep), sem queimar a retomada.
    const gateKind = gateResolution.gate?.kind;
    if (gateKind === "login_password" || gateKind === "login_code" || gateKind === "manual_login") {
      const attached = await computerSessions.attachForAction(conversationId, user.id).catch(() => null);
      const verification = attached
        ? await verifyLoggedIn(attached, gateResolution.gate?.origin ?? "about:blank").catch(() => null)
        : null;
      if (attached) await attached.close().catch(() => undefined);
      if (!verification?.verified) {
        const dto = pendingGateToDto(gateResolution);
        return NextResponse.json({
          controller,
          gateOutcome: "keep",
          gate: dto.gate,
          run: dto.run,
          resume: {
            resumed: false,
            reason: "gate_kept",
            detail:
              "Controle devolvido, mas a tela ainda está no login (ou não deu para confirmar) — a espera continua aberta no card.",
          },
          checkpoint: { saved: false, reason: "login_not_verified" },
        });
      }
    }
    // Devolução com contexto OPCIONAL: persiste o resultado da intervenção
    // no checkpoint durável e RETOMA a tarefa automaticamente — sem exigir
    // nova mensagem do usuário. Falha de retomada é honesta na resposta.
    let checkpointSaved = true;
    let checkpointError: string | null = null;
    try {
      await resolveHumanIntervention(conversationId, context, {
        runId: gateResolution.run?.id ?? null,
        expectedGateId: gateResolution.gate?.id,
      });
    } catch (error) {
      // Falha de checkpoint é VISÍVEL (auditoria P2): erro estruturado
      // sanitizado (sem payload/contexto do usuário) + estado explícito na
      // resposta; nunca anunciar retomada como sucesso sem checkpoint.
      checkpointSaved = false;
      checkpointError = error instanceof Error ? error.message : "falha desconhecida";
      console.error(
        JSON.stringify({
          scope: "computer_release_checkpoint",
          conversationId,
          checkpointSaved: false,
          error: checkpointError,
          at: new Date().toISOString(),
        })
      );
    }
    // A retomada (modelo + navegador, pode levar minutos) NÃO segura a
    // resposta: o controle já foi devolvido no CAS durável e o botão
    // "Devolver" ficava travado até o agente terminar. Roda em after()
    // na mesma invocação (maxDuration cobre); o resultado aparece na
    // conversa/Execução, e falha é registrada — nunca some em silêncio.
    after(async () => {
      try {
        const resume = await resumeAfterHumanReturn({
          userId: user.id,
          conversationId,
          context,
          contextConversationId,
          botId,
          // Identidade desta devolução (PR-2): o gate resolvido na
          // devolução vira o claim estável resume:<gateId>.
          runId: gateResolution.run?.id ?? null,
          gateId: gateResolution.gate?.id ?? null,
        });
        if (!resume.resumed) {
          console.error(
            JSON.stringify({
              scope: "computer_release_resume",
              conversationId,
              resumed: false,
              reason: resume.reason,
              detail: resume.detail ?? null,
              at: new Date().toISOString(),
            })
          );
        }
      } catch (error) {
        console.error(
          JSON.stringify({
            scope: "computer_release_resume",
            conversationId,
            resumed: false,
            reason: "resume_failed",
            detail: error instanceof Error ? error.message : "falha desconhecida",
            at: new Date().toISOString(),
          })
        );
      }
    });
    return NextResponse.json({
      controller,
      gateOutcome,
      gate: null,
      resume: {
        resumed: false,
        reason: "resume_scheduled",
        detail: "Controle devolvido; o agente está retomando a tarefa no servidor.",
      },
      checkpoint: checkpointSaved
        ? { saved: true }
        : { saved: false, error: checkpointError ?? "falha desconhecida" },
    });
  }

  return NextResponse.json({ controller });
}
