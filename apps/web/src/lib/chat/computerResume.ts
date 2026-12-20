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
    | "resume_failed";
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

export async function resumeAfterHumanReturn(opts: {
  userId: string;
  conversationId: string;
  context: string | null;
  /** null = sem seleção: sem pedido do balão, não inventa nem reusa contexto. */
  contextConversationId?: string | null;
  /** Bot dono do computador/cofre, quando o chamador sabe (sala/Bot Loja). */
  botId?: string | null;
}): Promise<ResumeOutcome> {
  const pendingGate = await getPendingLoginIntervention(opts.conversationId, {
    botId: opts.botId ?? null,
    userId: opts.userId,
  }).catch(() => null);
  const [rawCheckpoint, conversation] = await Promise.all([
    getLatestCheckpoint(opts.conversationId).catch(() => null),
    opts.contextConversationId === null
      ? Promise.resolve({ title: null, messages: [] as HandoffMessage[] })
      : loadConversationContext(opts.contextConversationId ?? opts.conversationId),
  ]);
  // Retomada por identidade (Fatia C): com gate pendente, o objetivo é
  // o do run vigente — checkpoint velho de run superseded nunca dirige.
  const checkpoint =
    rawCheckpoint && pendingGate?.objective
      ? { ...rawCheckpoint, objective: pendingGate.objective }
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

  const modelConfig = getModelConfig();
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
  }
}
