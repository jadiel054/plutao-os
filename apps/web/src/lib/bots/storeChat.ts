/**
 * Bot Loja — chat no espaço do bot (F2, parte B; servidor).
 *
 * O Bot Loja ainda não tinha registro em `agents`: aqui ele nasce
 * (lazy-create, idempotente) como bot de verdade — nome "Bot Loja",
 * avatar 🛒, handle interno `bot-loja.plutao.internal` — e ganha UMA
 * conversa por usuário (`conversations.botId`), reutilizando as tabelas
 * existentes. Nada de tabela nova nesta fatia.
 *
 * Responder: modelo Groq 20B (`groq/openai/gpt-oss-20b`, mesmo padrão de
 * `api/bots/store/run`) com system prompt de estado real
 * (`storeChatContext.ts`) + últimas 10 mensagens. Sem ações de escrita
 * pelo chat nesta fatia — ele conversa e informa; aprovar/link/postar
 * seguem no painel /bots/loja.
 *
 * Modelo indisponível: NÃO inventamos resposta. A mensagem do Jadiel (e a
 * reação) ficam gravadas e a rota responde 502 tipado
 * (`STORE_CHAT_MODEL_UNAVAILABLE`) para a UI mostrar o erro e permitir
 * tentar de novo — gravar um "desculpe" como se fosse o bot poluiria o
 * histórico e o contexto das próximas respostas.
 */
import { and, desc, eq } from "drizzle-orm";
import { agents, conversations, messages } from "@plutao/db";
import { getDb } from "@/lib/db";
import { callModelWithContingency } from "@/lib/runtime/model/path";
import { resolveCloudModelConfig } from "@/lib/runtime/model/resolveConfig";
import { allocateBotHandle } from "./handle";
import { listStoreActivityEvents } from "./storeActivity";
import {
  STORE_BOT_PERSONA,
  buildStoreChatSystemPrompt,
  buildWorkCards,
  nextStoreSlotLabel,
  summarizeStoreQueue,
  summarizeStoreRuns,
  type StoreWorkCard,
} from "./storeChatContext";
import { pickStoreChatReaction } from "./storeChatReaction";
import { detectChatBrowserRequest, detectContinueRequest } from "@/lib/chat/browserRequest";
import {
  sanitizeAssistantHistoryContent,
  sanitizeHistoryMessages,
} from "@/lib/chat/historySanitize";
import { getLatestCheckpoint } from "@/lib/chat/computerFlow";
import { resumeAfterHumanReturn } from "@/lib/chat/computerResume";
import { resolvePendingGate } from "@/lib/runs/gateView";
import { runChatBuildFlow } from "@/lib/chat/buildRunner";
import { loadConnectorRuntime } from "@/lib/chat/connectorRuntime";
import { buildConnectedConnectorSummary } from "@/lib/chat/connectorSummary";
import { listPendingStoreRunRequests, listStoreRuns } from "./storeRunHistory";
import { listStoreConversionEntries } from "./storeConversion";
import {
  formatBRL,
  recentConversionSummary,
  summarizeConversionByTag,
  sumConversion,
} from "./storeConversionView";
import type { StoreChatPromptInput } from "./storeChatContext";

export const STORE_BOT_NAME = "Bot Loja";
export const STORE_BOT_AVATAR = "🛒";
const STORE_CHAT_HISTORY_LIMIT = 50;
const STORE_CHAT_MODEL_HISTORY = 10;

export type StoreBotAgent = {
  id: string;
  name: string;
  handle: string | null;
  avatar: string | null;
};

export type StoreChatMessage = {
  id: string;
  role: string;
  content: string;
  createdAt: string;
  /** Emojis de reação do bot a esta mensagem (metadata.reactions). */
  reactions: string[];
};

export type StoreChatState = {
  bot: { id: string; name: string; avatar: string; handle: string | null };
  conversationId: string;
  messages: StoreChatMessage[];
  cards: StoreWorkCard[];
};

/**
 * Erro tipado de modelo indisponível. Carrega a mensagem do usuário já
 * gravada + a reação, para a rota devolver os dois no corpo do 502 (a UI
 * mostra a mensagem dele e o erro, sem fingir resposta do bot).
 */
export class StoreChatModelUnavailableError extends Error {
  readonly userMessage: StoreChatMessage;
  readonly reaction: string | null;
  constructor(userMessage: StoreChatMessage, reaction: string | null, cause?: string) {
    super(cause ? `STORE_CHAT_MODEL_UNAVAILABLE: ${cause}` : "STORE_CHAT_MODEL_UNAVAILABLE");
    this.name = "StoreChatModelUnavailableError";
    this.userMessage = userMessage;
    this.reaction = reaction;
  }
}

/**
 * Agente do Bot Loja do usuário, criando na primeira vez. Identificação:
 * bot do usuário com handle começando por "bot-loja" ou nome "Bot Loja"
 * (cobre criação manual futura). Idempotente.
 */
export async function getOrCreateStoreBotAgent(userId: string): Promise<StoreBotAgent> {
  const db = getDb();
  const bots = await db
    .select({
      id: agents.id,
      name: agents.name,
      handle: agents.handle,
      avatar: agents.avatar,
    })
    .from(agents)
    .where(and(eq(agents.userId, userId), eq(agents.kind, "bot")));
  const existing = bots.find(
    (bot) => bot.handle?.startsWith("bot-loja") || bot.name === STORE_BOT_NAME
  );
  if (existing) return existing;

  const handle = allocateBotHandle(
    STORE_BOT_NAME,
    bots.map((bot) => bot.handle ?? "").filter(Boolean)
  );
  const now = new Date();
  const inserted = await db
    .insert(agents)
    .values({
      userId,
      kind: "bot",
      name: STORE_BOT_NAME,
      handle,
      avatar: STORE_BOT_AVATAR,
      description:
        "Afiliado do Mercado Livre: coleta, ranqueia e escreve roteiros dos produtos com melhor chance de venda.",
      instructions: STORE_BOT_PERSONA,
      status: "active",
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    })
    .returning({
      id: agents.id,
      name: agents.name,
      handle: agents.handle,
      avatar: agents.avatar,
    });
  const created = inserted[0];
  if (!created) throw new Error("STORE_BOT_AGENT_CREATE_FAILED");
  return created;
}

/** A conversa do Bot Loja do usuário (a mais recente); cria se não houver. */
export async function getOrCreateStoreChatConversation(
  userId: string,
  agentId: string
): Promise<{ id: string }> {
  const db = getDb();
  const existing = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.userId, userId), eq(conversations.botId, agentId)))
    .orderBy(desc(conversations.updatedAt))
    .limit(1);
  if (existing[0]) return existing[0];

  const now = new Date();
  const inserted = await db
    .insert(conversations)
    .values({
      userId,
      botId: agentId,
      title: STORE_BOT_NAME,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: conversations.id });
  const created = inserted[0];
  if (!created) throw new Error("STORE_CHAT_CONVERSATION_CREATE_FAILED");
  return created;
}

function reactionsFromMetadata(metadata: unknown): string[] {
  if (typeof metadata !== "object" || metadata === null) return [];
  const reactions = (metadata as Record<string, unknown>).reactions;
  if (!Array.isArray(reactions)) return [];
  return reactions
    .map((entry) =>
      typeof entry === "object" && entry !== null
        ? (entry as Record<string, unknown>).emoji
        : null
    )
    .filter((emoji): emoji is string => typeof emoji === "string" && emoji !== "");
}

function toStoreChatMessage(row: {
  id: string;
  role: string;
  content: string;
  metadata: unknown;
  createdAt: Date | string | null;
}): StoreChatMessage {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : (row.createdAt ?? new Date().toISOString()),
    reactions: reactionsFromMetadata(row.metadata),
  };
}

/** Últimas `limit` mensagens da conversa, em ordem cronológica (asc). */
export async function listStoreChatMessages(
  conversationId: string,
  limit = STORE_CHAT_HISTORY_LIMIT
): Promise<StoreChatMessage[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(limit);
  return rows.reverse().map(toStoreChatMessage);
}

async function appendStoreChatMessage(
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  reaction?: string | null
): Promise<StoreChatMessage> {
  const db = getDb();
  const inserted = await db
    .insert(messages)
    .values({
      conversationId,
      role,
      // Assistente grava limpo (sanitização central); usuário intacto.
      content: role === "assistant" ? sanitizeAssistantHistoryContent(content) : content,
      metadata: {
        source: "store-chat",
        reactions: reaction ? [{ emoji: reaction, by: "bot" }] : [],
      },
    })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error("STORE_CHAT_MESSAGE_CREATE_FAILED");
  await db
    .update(conversations)
    .set({ updatedAt: new Date() })
    .where(eq(conversations.id, conversationId));
  return toStoreChatMessage(row);
}

/** Mesmo padrão de `groqConfig` em api/bots/store/run/route.ts (réplica local). */
function groqChatConfig() {
  const resolved = resolveCloudModelConfig("groq/openai/gpt-oss-20b");
  if (!resolved.ok) throw new Error(`GROQ_MODEL_UNAVAILABLE: ${resolved.error}`);
  return resolved.config;
}

/**
 * Estado do chat para a UI: bot + histórico + cards de trabalho.
 * Sem tabela de atividade (parte A/migration ainda não pousou) os cards
 * vêm vazios — o chat não quebra por causa do feed.
 */
export async function getStoreChatState(userId: string): Promise<StoreChatState> {
  const agent = await getOrCreateStoreBotAgent(userId);
  const conversation = await getOrCreateStoreChatConversation(userId, agent.id);
  const history = await listStoreChatMessages(conversation.id);

  let cards: StoreWorkCard[] = [];
  try {
    const activity = await listStoreActivityEvents(5);
    cards = activity.tableExists ? buildWorkCards(activity.events) : [];
  } catch (error) {
    console.warn(
      "[storeChat] leitura da atividade falhou (chat segue sem cards):",
      error instanceof Error ? error.message : "unknown"
    );
  }

  return {
    conversationId: conversation.id,
    bot: {
      id: agent.id,
      name: agent.name,
      avatar: agent.avatar ?? STORE_BOT_AVATAR,
      handle: agent.handle,
    },
    messages: sanitizeHistoryMessages(history),
    cards,
  };
}

/**
 * Envia uma mensagem do Jadiel e devolve a resposta do Bot Loja.
 * Lança `StoreChatModelUnavailableError` quando o modelo não responde
 * (mensagem do usuário e reação já gravadas — ver cabeçalho).
 */
export async function sendStoreChatMessage(
  userId: string,
  message: string
): Promise<{ userMessage: StoreChatMessage; reply: StoreChatMessage; reaction: string | null }> {
  const agent = await getOrCreateStoreBotAgent(userId);
  const conversation = await getOrCreateStoreChatConversation(userId, agent.id);
  const priorHistory = await listStoreChatMessages(
    conversation.id,
    STORE_CHAT_MODEL_HISTORY
  );

  const reaction = pickStoreChatReaction(message);
  const userMessage = await appendStoreChatMessage(
    conversation.id,
    "user",
    message,
    reaction
  );

  // Pedido de navegador/login ("abra o Mercado Livre e faça login"):
  // executa de verdade pela mesma rota determinística do chat
  // principal — abre o navegador do bot, para na tela de login e o
  // card seguro (F5/F6) pede o método nesta conversa. Antes este
  // chat era só modelo sem ferramenta: o bot respondia que não
  // consegue abrir navegador nem login e mandava o Jadiel fazer
  // manualmente (falha provada em 2026-12-18).
  // "Continue/prossiga" com tarefa em andamento (ex.: acabou de fazer
  // login): retoma do checkpoint e conclui sozinho, sem repetir pedido.
  if (detectContinueRequest(message)) {
    const checkpoint = await getLatestCheckpoint(conversation.id).catch(() => null);
    if (checkpoint?.objective?.trim()) {
      // Identidade da retomada (PR-2): run/gate vigentes atravessam
      // para o claim da retomada ser estável por gate.
      const gateResolution = await resolvePendingGate({
        conversationId: conversation.id,
        botId: agent.id,
        userId,
      }).catch(() => null);
      const resumed = await resumeAfterHumanReturn({
        userId,
        conversationId: conversation.id,
        context: "Login feito / controle devolvido. Continue a tarefa original até concluir.",
        botId: agent.id,
        runId: gateResolution?.run?.id ?? null,
        gateId: gateResolution?.gate?.id ?? null,
      }).catch(() => null);
      if (resumed?.resumed) {
        const history = await listStoreChatMessages(conversation.id, 5);
        const last = [...history].reverse().find((entry) => entry.role === "assistant");
        if (last) return { userMessage, reply: last, reaction };
      }
    }
  }

  const browserRequest = detectChatBrowserRequest(message);
  if (browserRequest) {
    let replyContent: string;
    try {
      // Conectores conectados (incl. MCP/Kiwify) visíveis na narrativa
      // do navegador — best-effort: falhar aqui não bloqueia o fluxo.
      const connectorSummary = await loadConnectorRuntime(userId)
        .then((snap) => buildConnectedConnectorSummary(snap.connectors))
        .catch(() => "");
      // Fatias automáticas: orçamento esgotado com progresso continua
      // sozinho no mesmo pedido (checkpoint + tela viva), sem exigir
      // "continue" do usuário. Teto de fatias vem do próprio runner.
      let flow = await runChatBuildFlow({
        userId,
        conversationId: conversation.id,
        userText: message,
        targetUrl: browserRequest.url,
        history: priorHistory.map((entry) => ({
          role: entry.role,
          content: entry.content,
        })),
        modelConfig: groqChatConfig(),
        mode: "browser",
        connectorBlock: connectorSummary,
        botId: agent.id,
      });
      while (flow.executed && flow.status === "continuing" && flow.continuationState) {
        flow = await runChatBuildFlow({
          userId,
          conversationId: conversation.id,
          userText: message,
          history: [],
          modelConfig: groqChatConfig(),
          mode: "browser",
          connectorBlock: connectorSummary,
          botId: agent.id,
          initialState: flow.continuationState,
          resumeLivePage: true,
        });
      }
      replyContent =
        flow.executed && flow.finalText.trim()
          ? flow.finalText.trim()
          : "Abri o navegador, mas a execução não concluiu agora. Seu pedido ficou registrado; tente de novo em instantes.";
    } catch (error) {
      throw new StoreChatModelUnavailableError(
        userMessage,
        reaction,
        error instanceof Error ? error.message : "unknown"
      );
    }
    const reply = await appendStoreChatMessage(conversation.id, "assistant", replyContent);
    return { userMessage, reply, reaction };
  }

  let replyContent: string;
  try {
    const now = new Date();
    const listing = await listStoreRuns(5);
    const pendingRequests = listing.tableExists
      ? await listPendingStoreRunRequests()
      : [];
    const latestOkRun = listing.runs.find((run) => run.ok) ?? null;
    // Livro de conversão (F6), best-effort: sem leitura, o prompt diz
    // "não ativado" e o bot não inventa venda.
    let conversion: StoreChatPromptInput["conversion"];
    try {
      const book = await listStoreConversionEntries();
      const totals = sumConversion(book.entries);
      const recent = recentConversionSummary(book.entries, now);
      const best = summarizeConversionByTag(book.entries).find(
        (summary) => summary.orders > 0
      );
      conversion = {
        tableExists: book.tableExists,
        totalClicks: totals.clicks,
        totalOrders: totals.orders,
        totalCommission: formatBRL(totals.commissionCents),
        totalEntries: totals.entries,
        recentClicks: recent.clicks,
        recentOrders: recent.orders,
        recentCommission: formatBRL(recent.commissionCents),
        recentEntries: recent.entries,
        bestTag: best?.tag ?? null,
        bestTagOrders: best?.orders ?? 0,
        bestTagCommission: formatBRL(best?.commissionCents ?? 0),
      };
    } catch (error) {
      console.warn(
        "[storeChat] leitura do livro de conversão falhou (chat segue sem):",
        error instanceof Error ? error.message : "unknown"
      );
    }
    const systemPrompt = buildStoreChatSystemPrompt({
      nowIso: now.toISOString(),
      nextSlotLabel: nextStoreSlotLabel(now),
      recentRuns: summarizeStoreRuns(listing.runs),
      queue: summarizeStoreQueue(latestOkRun),
      pendingRequests: pendingRequests.length,
      conversion,
    });

    // Sala-texto tinha tiro único Groq sem contingência (auditoria B):
    // agora primária provada + cadeia, payload com orçamento da rota.
    const { result } = await callModelWithContingency({
      primary: groqChatConfig(),
      pathLabel: "sala-texto",
      requireContent: true,
      messages: [
      { role: "system", content: systemPrompt },
      ...priorHistory
        .filter(
          (entry): entry is StoreChatMessage & { role: "user" | "assistant" } =>
            entry.role === "user" || entry.role === "assistant"
        )
        .map((entry) => ({ role: entry.role, content: entry.content })),
      { role: "user", content: message },
      ],
    });
    replyContent = result.content.trim();
    if (!replyContent) throw new Error("STORE_CHAT_EMPTY_REPLY");
  } catch (error) {
    throw new StoreChatModelUnavailableError(
      userMessage,
      reaction,
      error instanceof Error ? error.message : "unknown"
    );
  }

  const reply = await appendStoreChatMessage(conversation.id, "assistant", replyContent);
  return { userMessage, reply, reaction };
}
