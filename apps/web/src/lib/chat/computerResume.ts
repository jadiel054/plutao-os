/**
 * RETOMADA AUTOMÁTICA após passar o navegador ao agente (handoff).
 *
 * Fontes de contexto, nesta ordem (decisão pura em browserHandoff.ts):
 * pedido explícito do usuário → checkpoint real de tarefa → contexto da
 * conversa selecionada (título + mensagens recentes, que agora CHEGAM ao
 * agente como history — antes era history: [] e o agente não sabia do que
 * a conversa tratava). Sem nenhuma fonte, NÃO se inventa tarefa:
 * needs_instruction, e a tela pergunta num balão flutuante.
 *
 * Honestidade obrigatória:
 *  - se a sessão expirou/foi perdida (Free), isso é DECLARADO na retomada
 *    — nunca se afirma que a MESMA sessão voltou;
 *  - sem cliente de modelo, também não retoma (rollback honesto).
 */
import { desc, eq } from "drizzle-orm";
import { conversations, messages } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getModelConfig } from "@/lib/runtime/model/config";
import {
  resolveUserBotCloudModelConfig,
  resolveUserCloudModelConfig,
} from "@/lib/runtime/model/resolveUserConfig";
import { loadOwnedBot } from "@/lib/bots/context";
import { computerSessions } from "@/lib/computer/sessionManager";
import { emitComputerState } from "./computer";
import {
  getLatestCheckpoint,
  getPendingLoginIntervention,
  type ComputerCheckpoint,
} from "./computerFlow";
import {
  decideBrowserHandoff,
  type BrowserHandoffDecision,
  type HandoffMessage,
} from "./browserHandoff";
import { runChatBuildFlow } from "./buildRunner";
import { loadConnectorRuntime } from "./connectorRuntime";
import { buildConnectedConnectorSummary } from "./connectorSummary";
import { persistMessagePair } from "./persistChatMessages";
import { isTerminalRunStatus } from "@plutao/domain";
import {
  appendRunEvent,
  getRunStore,
  type GateRecord,
  type RunRecord,
  type RunStorePort,
} from "@/lib/runs/runStore";
import {
  claimRunOwnership,
  getProcessWorkerId,
  startRunOwnershipHeartbeat,
} from "@/lib/runs/runOwner";

/** Persiste pedido+resultado sem nunca derrubar a retomada. */
async function safePersistPair(
  conversationId: string,
  userText: string,
  assistantText: string
): Promise<void> {
  try {
    await persistMessagePair(getDb(), conversationId, userText, assistantText);
  } catch (error) {
    console.error("[computerResume] persistir pedido/resultado falhou:", error);
  }
}

export type ResumeOutcome = {
  resumed: boolean;
  reason:
    | "resumed"
    | "needs_instruction"
    | "no_checkpoint"
    | "model_not_configured"
    | "build_already_running"
    | "run_state_unavailable"
    | "already_resuming"
    | "run_not_active"
    | "resume_failed";
  /** Identidade do run/gate resolvida para esta retomada, quando houver. */
  runId?: string;
  gateId?: string;
  /** De onde veio o contexto que o agente recebeu. */
  source?: BrowserHandoffDecision["kind"];
  /** Rótulo curto para a tela ("contexto da conversa X"). */
  label?: string;
  detail?: string;
  /** Aviso honesto sobre o estado do navegador (ex.: sessão perdida no Free). */
  browserNotice?: string;
  iterations?: number;
  stepsOk?: number;
  stepsTotal?: number;
};

/** Aviso HONESTO sobre a sessão do navegador na retomada (Free). */
export function browserSessionNotice(
  checkpoint: ComputerCheckpoint | null,
  status: string | null
): string | undefined {
  if (!checkpoint) return undefined;
  const live = status === "ready" || status === "creating";
  if (!status || status === "offline") {
    return undefined;
  }
  if (status === "expired" || status === "closed" || status === "error") {
    return (
      `A sessão do navegador remoto foi perdida (${status}) — no plano Free a reconexão abre um navegador NOVO, ` +
      `então a tarefa CONTINUA mas a MESMA sessão NÃO foi restaurada. Informe essa limitação ao usuário.`
    );
  }
  if (live) return undefined;
  return `Estado do navegador na retomada: ${status}.`;
}

/** Título + mensagens recentes da conversa (contexto real do handoff). */
export async function loadConversationContext(
  conversationId: string
): Promise<{ title: string | null; messages: HandoffMessage[] }> {
  try {
    const db = getDb();
    const [conv] = await db
      .select({ title: conversations.title })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);
    const rows = await db
      .select({ role: messages.role, content: messages.content })
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(desc(messages.createdAt))
      .limit(12);
    return {
      title: conv?.title ?? null,
      messages: rows
        .reverse()
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) })),
    };
  } catch {
    return { title: null, messages: [] };
  }
}

/**
 * Prévia do handoff para a tela decidir ANTES de devolver o controle:
 * com contexto, devolve direto e o agente prossegue; sem contexto, a
 * tela abre o balão e pergunta o que fazer.
 */
export async function previewBrowserHandoff(
  conversationId: string,
  // undefined = legado (contexto da própria sessão); null = usuário NÃO
  // selecionou contexto ("Nova conversa Navegador") — nunca reusar o
  // contexto vinculado à sessão; string = conversa selecionada no seletor.
  contextConversationId?: string | null
): Promise<{
  hasContext: boolean;
  source: BrowserHandoffDecision["kind"];
  label: string;
}> {
  if (contextConversationId === null) {
    return { hasContext: false, source: "needs_instruction", label: "sem contexto ainda" };
  }
  const [checkpoint, context] = await Promise.all([
    getLatestCheckpoint(conversationId).catch(() => null),
    loadConversationContext(contextConversationId ?? conversationId),
  ]);
  const decision = decideBrowserHandoff({
    checkpoint,
    conversationTitle: context.title,
    messages: context.messages,
  });
  return {
    hasContext: decision.kind !== "needs_instruction",
    source: decision.kind,
    label: decision.label,
  };
}

/**
 * Identidade da retomada (PR-2 F5): o run/gate de quem a devolução é.
 *
 * - `runId`/`gateId` explícitos mandam: gate precisa existir, pertencer
 *   ao run informado (se houver) e não estar cancelado/expirado; run
 *   precisa existir, ser do usuário (dono nulo = legado) e estar ativo.
 *   Identidade que não confere NÃO cai para checkpoint/contexto: é
 *   `run_not_active`, sem executar nada.
 * - Sem ids (chamadores atuais): run ativo da conversa, senão o run do
 *   gate pendente, senão o run ativo do bot com dono estrito — mesma
 *   ordem de gateView. Sem run ativo, o último run da conversa decide
 *   se o checkpoint ainda pode dirigir: terminal/superseded/stopped
 *   bloqueia o checkpoint (pedido explícito novo ainda executa, sem o
 *   checkpoint velho). Sem run nenhum (legado pré-runs), o checkpoint
 *   segue dirigindo como antes, mas sem claim — não há onde gravar.
 * - Erro de leitura LANÇA: quem chama falha fechado, nunca retoma pelo
 *   checkpoint velho fingindo que não há espera/run.
 */
type ResumeIdentity =
  | {
      kind: "active";
      run: RunRecord;
      /** Gate resolvido desta devolução (identidade estável do claim). */
      gate: GateRecord | null;
    }
  | { kind: "legacy" }
  | { kind: "checkpoint_blocked"; run: RunRecord }
  | { kind: "not_active"; detail: string; runId?: string; gateId?: string };

async function resolveResumeIdentity(
  store: RunStorePort,
  opts: {
    userId: string;
    conversationId: string;
    botId?: string | null;
    runId?: string | null;
    gateId?: string | null;
  },
  pendingGateRunId: string | null
): Promise<ResumeIdentity> {
  const ownerOk = (run: RunRecord) => !run.userId || run.userId === opts.userId;
  const botOk = (run: RunRecord) =>
    !opts.botId || !run.botId || run.botId === opts.botId;

  if (opts.gateId) {
    const gate = await store.getGate(opts.gateId);
    if (!gate) {
      return {
        kind: "not_active",
        detail: "gate da devolução não encontrado — nenhuma retomada executada.",
        gateId: opts.gateId,
      };
    }
    if (opts.runId && opts.runId !== gate.runId) {
      return {
        kind: "not_active",
        detail: "gate e run da devolução não são do mesmo run — nenhuma retomada executada.",
        runId: opts.runId,
        gateId: gate.id,
      };
    }
    if (gate.status === "cancelled" || gate.status === "expired") {
      return {
        kind: "not_active",
        detail: `gate da devolução está ${gate.status} — checkpoint dessa espera não retoma.`,
        runId: gate.runId,
        gateId: gate.id,
      };
    }
    const run = await store.getRun(gate.runId);
    if (!run || !ownerOk(run) || !botOk(run) || isTerminalRunStatus(run.status)) {
      return {
        kind: "not_active",
        detail: "run do gate da devolução não está ativo — nenhuma retomada executada.",
        runId: gate.runId,
        gateId: gate.id,
      };
    }
    // Gate ainda pendente: a espera não terminou. Não vira identidade
    // estável do claim (senão a retomada pós-resolução nasceria
    // duplicada); o claim usa runId:epoch:lastSeq e o fluxo esbarra
    // na parada dura como hoje.
    return { kind: "active", run, gate: gate.status === "resolved" ? gate : null };
  }

  if (opts.runId) {
    const run = await store.getRun(opts.runId);
    if (!run || !ownerOk(run) || !botOk(run) || isTerminalRunStatus(run.status)) {
      return {
        kind: "not_active",
        detail: "run da devolução não está ativo — nenhuma retomada executada.",
        runId: opts.runId,
      };
    }
    return { kind: "active", run, gate: null };
  }

  const conversationRun = await store.findActiveRunForConversation(opts.conversationId);
  if (conversationRun && !ownerOk(conversationRun)) {
    return {
      kind: "not_active",
      detail: "run ativo da conversa é de outro dono — nenhuma retomada executada.",
    };
  }
  // Gate pendente do bot pode viver em outra conversa: ele é a espera
  // vigente e manda na identidade, sem sombrear pelo run da conversa.
  if (pendingGateRunId && pendingGateRunId !== conversationRun?.id) {
    const gateRun = await store.getRun(pendingGateRunId);
    if (gateRun && gateRun.userId === opts.userId && !isTerminalRunStatus(gateRun.status)) {
      return { kind: "active", run: gateRun, gate: null };
    }
  }
  if (conversationRun) return { kind: "active", run: conversationRun, gate: null };
  if (opts.botId) {
    const botRun =
      (await store.findActiveRunWithPendingGateForBot(opts.botId)) ??
      (await store.findActiveRunForBot(opts.botId));
    if (botRun && botRun.userId === opts.userId) {
      return { kind: "active", run: botRun, gate: null };
    }
  }
  const latest = await store.findLatestRunForConversation(opts.conversationId);
  if (latest && ownerOk(latest) && isTerminalRunStatus(latest.status)) {
    return { kind: "checkpoint_blocked", run: latest };
  }
  return { kind: "legacy" };
}

export async function resumeAfterHumanReturn(opts: {
  userId: string;
  conversationId: string;
  context: string | null;
  /** null = sem seleção: sem pedido do balão, não inventa nem reusa contexto. */
  contextConversationId?: string | null;
  /** Bot dono do computador/cofre, quando o chamador sabe (sala/Bot Loja). */
  botId?: string | null;
  /** Run desta devolução, quando o chamador sabe (identidade estrita). */
  runId?: string | null;
  /** Gate resolvido desta devolução, quando o chamador sabe. */
  gateId?: string | null;
}): Promise<ResumeOutcome> {
  // Falha fechada (F5): erro de leitura do gate/run NÃO vira "sem
  // espera" retomando pelo checkpoint velho — nomeia e não executa.
  let pendingGate: Awaited<ReturnType<typeof getPendingLoginIntervention>>;
  let identity: ResumeIdentity;
  const store = getRunStore();
  try {
    pendingGate = await getPendingLoginIntervention(opts.conversationId, {
      botId: opts.botId ?? null,
      userId: opts.userId,
    });
    identity = await resolveResumeIdentity(store, opts, pendingGate?.runId ?? null);
  } catch {
    return {
      resumed: false,
      reason: "run_state_unavailable",
      detail:
        "Não consegui ler o estado da espera/missão agora — nenhuma retomada executada pelo checkpoint; tente de novo em instantes.",
    };
  }
  if (identity.kind === "not_active") {
    return {
      resumed: false,
      reason: "run_not_active",
      detail: identity.detail,
      ...(identity.runId ? { runId: identity.runId } : {}),
      ...(identity.gateId ? { gateId: identity.gateId } : {}),
    };
  }
  const activeRun = identity.kind === "active" ? identity.run : null;
  const [rawCheckpoint, conversation] = await Promise.all([
    getLatestCheckpoint(opts.conversationId).catch(() => null),
    opts.contextConversationId === null
      ? Promise.resolve({ title: null, messages: [] as HandoffMessage[] })
      : loadConversationContext(opts.contextConversationId ?? opts.conversationId),
  ]);
  // Retomada por identidade: o objetivo é o do run vigente — checkpoint
  // de run terminal/superseded/stopped não dirige nada (some da decisão;
  // pedido explícito/contexto ainda podem executar como pedido novo).
  const checkpoint =
    identity.kind === "checkpoint_blocked"
      ? null
      : rawCheckpoint && (activeRun?.objective || pendingGate?.objective)
        ? { ...rawCheckpoint, objective: activeRun?.objective || pendingGate!.objective! }
        : rawCheckpoint;
  const decision = decideBrowserHandoff({
    instruction: opts.context,
    // Sem seleção e sem pedido: balão pergunta — checkpoint/contexto da
    // sessão vinculada não substituem a escolha do usuário no seletor.
    checkpoint:
      opts.contextConversationId === null && !opts.context?.trim() ? null : checkpoint,
    conversationTitle: conversation.title,
    messages: conversation.messages,
    pageUrl: checkpoint?.pageUrl ?? null,
  });
  if (decision.kind === "needs_instruction" || !decision.directive) {
    // Só havia checkpoint de run terminal: nomeia isso, não "sem tarefa".
    if (identity.kind === "checkpoint_blocked" && rawCheckpoint) {
      return {
        resumed: false,
        reason: "run_not_active",
        source: decision.kind,
        label: decision.label,
        detail: `a tarefa anterior terminou (${identity.run.status}) — o checkpoint dela não retoma; me peça de novo se quiser uma tarefa nova.`,
        runId: identity.run.id,
      };
    }
    return {
      resumed: false,
      reason: "needs_instruction",
      source: decision.kind,
      label: decision.label,
      detail:
        "sem pedido, sem tarefa em andamento e sem contexto nesta conversa — o agente pergunta o que fazer em vez de inventar uma tarefa.",
    };
  }

  const view = await computerSessions.durableView(opts.conversationId, opts.userId).catch(() => null);
  const browserNotice = browserSessionNotice(checkpoint, view?.status ?? null);

  // PR-3: retomada usa a mesma primária do chat (bot > preferência >
  // global), não só a config global como antes.
  const resumeBot = opts.botId
    ? await loadOwnedBot(opts.botId, opts.userId, { includeArchived: true }).catch(() => null)
    : null;
  const botResolution = resumeBot?.model
    ? await resolveUserBotCloudModelConfig(opts.userId, resumeBot.model).catch(() => null)
    : null;
  const userResolution =
    botResolution?.ok
      ? botResolution
      : await resolveUserCloudModelConfig(opts.userId).catch(() => null);
  const modelConfig =
    (userResolution?.ok ? userResolution.config : null) ?? getModelConfig();
  if (!modelConfig) {
    return {
      resumed: false,
      reason: "model_not_configured",
      source: decision.kind,
      label: decision.label,
      detail: "sem cliente de modelo — a retomada acontece na próxima mensagem do usuário.",
      browserNotice,
    };
  }

  // CLAIM ATÔMICO da retomada (F5): observation com idempotencyKey
  // resume:<gateId> (gate resolvido = identidade estável da devolução)
  // ou resume:<runId:epoch:lastSeq> sem gate. Duplicado — clique duplo,
  // retry da rota, after() repetido — volta já retomando SEM executar
  // de novo nem persistir mensagem duplicada. O claim só nasce depois
  // da decisão e do modelo configurado: needs_instruction/sem modelo
  // não queimam a identidade de uma retomada que nunca executou.
  // Limite honesto: sem gateId, duplicado SEQUENCIAL depois que a
  // primeira retomada já avançou o lastSeq gera chave nova (é
  // indistinguível de uma devolução nova legítima) — chamador que
  // sabe o gate deve passá-lo; build_already_running é a segunda linha.
  // Heartbeat do dono durante a retomada inteira; limpo no finally
  // do fluxo, sempre (sucesso, falha ou retorno antecipado).
  let stopOwnershipHeartbeat: (() => void) | null = null;
  let ownershipWorkerId: string | null = null;
  if (activeRun) {
    const resolvedGate = identity.kind === "active" ? identity.gate : null;
    // DONO DO RUN (PR-2) ANTES do claim da retomada: outro worker com
    // lease vigente já está executando — não executa duplicado e não
    // queima a identidade resume:<gateId> desta devolução.
    const workerId = getProcessWorkerId();
    let ownership: Awaited<ReturnType<typeof claimRunOwnership>>;
    try {
      ownership = await claimRunOwnership(store, activeRun.id, workerId, new Date());
    } catch {
      return {
        resumed: false,
        reason: "run_state_unavailable",
        source: decision.kind,
        label: decision.label,
        detail:
          "Não consegui assumir a execução desta tarefa agora — nenhuma ação executada; tente de novo em instantes.",
        browserNotice,
        runId: activeRun.id,
        ...(resolvedGate ? { gateId: resolvedGate.id } : {}),
      };
    }
    if (!ownership.claimed) {
      return {
        resumed: false,
        reason:
          ownership.reason === "owned_by_other"
            ? "already_resuming"
            : ownership.reason === "terminal"
              ? "run_not_active"
              : "run_state_unavailable",
        source: decision.kind,
        label: decision.label,
        detail:
          ownership.reason === "owned_by_other"
            ? "esta tarefa já está sendo executada por outro processo — não executei a retomada duplicada."
            : "Não consegui assumir a execução desta tarefa agora — nenhuma ação executada; tente de novo em instantes.",
        browserNotice,
        runId: activeRun.id,
        ...(resolvedGate ? { gateId: resolvedGate.id } : {}),
      };
    }
    ownershipWorkerId = workerId;
    const claimKey = resolvedGate
      ? `resume:${resolvedGate.id}`
      : `resume:${activeRun.id}:${activeRun.epoch}:${activeRun.lastSeq}`;
    try {
      const claim = await appendRunEvent(store, {
        runId: activeRun.id,
        epoch: activeRun.epoch,
        type: "observation",
        actor: "harness",
        correlationId: resolvedGate?.id ?? null,
        idempotencyKey: claimKey,
        payload: {
          resumeClaim: true,
          source: decision.kind,
          ...(resolvedGate ? { gateId: resolvedGate.id } : {}),
        },
      });
      if (claim.duplicate) {
        return {
          resumed: false,
          reason: "already_resuming",
          source: decision.kind,
          label: decision.label,
          detail: "esta devolução já está retomando a tarefa — não executei de novo.",
          browserNotice,
          runId: activeRun.id,
          ...(resolvedGate ? { gateId: resolvedGate.id } : {}),
        };
      }
    } catch {
      // Run virou terminal/época mudou entre resolver e claim, ou a
      // escrita falhou: falha fechada, nenhuma execução sem claim.
      const current = await store.getRun(activeRun.id).catch(() => null);
      return {
        resumed: false,
        reason:
          current && (isTerminalRunStatus(current.status) || current.epoch !== activeRun.epoch)
            ? "run_not_active"
            : "run_state_unavailable",
        source: decision.kind,
        label: decision.label,
        detail:
          "Não consegui registrar a retomada no estado da missão — nenhuma ação executada; tente de novo em instantes.",
        browserNotice,
        runId: activeRun.id,
      };
    }
  }

  // Claims vencidos: heartbeat do dono até o fim da retomada.
  if (activeRun && ownershipWorkerId) {
    stopOwnershipHeartbeat = startRunOwnershipHeartbeat(
      store,
      activeRun.id,
      ownershipWorkerId
    );
  }
  await emitComputerState(
    opts.conversationId,
    "working",
    `agente assumiu o navegador (${decision.label}) e está executando`
  ).catch(() => undefined);

  const connectorSummary = await loadConnectorRuntime(opts.userId)
    .then((snap) => buildConnectedConnectorSummary(snap.connectors))
    .catch(() => "");
  try {
    const flow = await runChatBuildFlow({
      connectorBlock: connectorSummary,
      userId: opts.userId,
      conversationId: opts.conversationId,
      userText: decision.directive,
      // O contexto da conversa selecionada chega de verdade ao agente.
      history: conversation.messages,
      modelConfig,
      mode: "browser",
      onStep: undefined,
      botId: opts.botId ?? null,
      // Retomada lê a tela viva autenticada em vez de re-navegar para a
      // URL do checkpoint (que podia cair de novo no login).
      resumeLivePage: true,
    });
    // Pedido e resultado VISÍVEIS na conversa: antes a retomada rodava
    // (ou falhava) sem deixar mensagem nenhuma — conversa com 0
    // mensagens e tela sem navegar, sem erro nomeado para o usuário.
    const userVisible =
      opts.context?.trim() ||
      `Passei o navegador para você (${decision.label}). Prossiga.`;
    if (!flow.executed) {
      await safePersistPair(
        opts.conversationId,
        userVisible,
        flow.reason === "build_already_running"
          ? "Já há uma execução em andamento nesta conversa — seu pedido entra assim que ela terminar."
          : flow.reason === "run_state_unavailable"
            ? "Não consegui ler o estado da espera de login agora — nenhuma ação executada. Seu pedido ficou registrado aqui; me peça de novo em instantes."
            : "Não consegui executar agora: o modelo não respondeu. Seu pedido ficou registrado aqui; me peça de novo em instantes."
      );
      return {
        resumed: false,
        reason:
          flow.reason === "build_already_running"
            ? "build_already_running"
            : flow.reason === "run_state_unavailable"
              ? "run_state_unavailable"
              : "model_not_configured",
        source: decision.kind,
        label: decision.label,
        detail:
          flow.reason === "build_already_running" ||
          flow.reason === "run_state_unavailable"
            ? flow.notice
            : undefined,
        browserNotice,
      };
    }
    const stepsOk = flow.steps.filter((s) => s.ok).length;
    await safePersistPair(
        opts.conversationId,
      userVisible,
      flow.finalText?.trim() ||
        (stepsOk > 0
          ? `Executei no navegador (${stepsOk} de ${flow.steps.length} passo(s) concluído(s)).`
          : "Tentei executar no navegador, mas nenhum passo concluiu — a sessão pode estar indisponível. Tente de novo em instantes.")
    );
    return {
      resumed: true,
      reason: "resumed",
      source: decision.kind,
      label: decision.label,
      browserNotice,
      iterations: flow.iterations,
      stepsOk: flow.steps.filter((s) => s.ok).length,
      stepsTotal: flow.steps.length,
      ...(activeRun ? { runId: activeRun.id } : {}),
      ...(identity.kind === "active" && identity.gate
        ? { gateId: identity.gate.id }
        : {}),
    };
  } catch (error) {
    await safePersistPair(
        opts.conversationId,
      opts.context?.trim() || `Passei o navegador para você (${decision.label}). Prossiga.`,
      `Não consegui executar: ${error instanceof Error ? error.message : "falha desconhecida"}. Seu pedido ficou registrado aqui.`
    );
    return {
      resumed: false,
      reason: "resume_failed",
      source: decision.kind,
      label: decision.label,
      detail: error instanceof Error ? error.message : undefined,
      browserNotice,
    };
  } finally {
    stopOwnershipHeartbeat?.();
  }
}
