/**
 * Contexto de bots personalizados no pipeline do Chat.
 *
 * Responsabilidades:
 * - carregar um bot SOMENTE do dono (isolamento por usuário, fail-closed);
 * - decidir qual bot conduz uma conversa (persistido na conversa > pedido);
 * - compor o bloco de contexto do bot no system prompt;
 * - dizer quais ferramentas estão realmente habilitadas;
 * - filtrar a publicidade de conectores para não prometer tool desligada.
 */
import { and, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import {
  BOT_KIND,
  BOT_LIMITS,
  BOT_TOOL_CATALOG,
  botToolLabel,
  normalizeBotToolIds,
} from "./constants";
import type { BotKnowledgeEntry } from "./validation";
import { buildBotFilesBlock, type BotFileContextEntry } from "./botFiles";
import { buildBotSkillsBlock, type EnabledBotSkill } from "./skills";

export type BotRecord = {
  id: string;
  userId: string;
  kind: string;
  name: string;
  description: string | null;
  avatar: string | null;
  avatarUrl?: string | null;
  handle?: string | null;
  autonomyLevel?: string;
  instructions: string | null;
  tools: unknown;
  knowledge: unknown;
  model: string | null;
  memoryEnabled: boolean;
  welcomeMessage: string | null;
  status: string;
  isArchived: boolean;
  isFavorite: boolean;
};

/** Dados mínimos expostos ao Chat/UI (sem instruções nem conhecimento). */
export type BotSummary = {
  id: string;
  name: string;
  avatar: string | null;
  avatarUrl?: string | null;
  handle?: string | null;
  description: string | null;
  model: string | null;
  tools: string[];
  memoryEnabled: boolean;
  welcomeMessage: string | null;
};

export type ConnectorBotSnapshot = {
  githubConnected: boolean;
  githubLogin?: string | null;
  vercelConnected: boolean;
  vercelLogin?: string | null;
  supabaseConnected: boolean;
  telegramConnected: boolean;
  cloudflareConnected: boolean;
  renderConnected: boolean;
  /**
   * Snapshot completo (loadConnectorRuntime): inclui MCP personalizado
   * (ex.: Kiwify) — sem isto o bloco só iterava os 6 hardcoded e o MCP
   * conectado era invisível para o bot (bateria 2026-12-20).
   */
  connectors?: ReadonlyArray<{
    id?: string;
    displayName: string;
    provider: string;
    status: string;
    capabilities?: ReadonlyArray<{ name: string }> | null;
  }>;
};

const CONNECTOR_LABELS: Array<{
  id: string;
  label: string;
  connected: (snapshot: ConnectorBotSnapshot) => boolean;
  login?: (snapshot: ConnectorBotSnapshot) => string | null | undefined;
}> = [
  { id: "github", label: "GitHub", connected: (s) => s.githubConnected, login: (s) => s.githubLogin },
  { id: "vercel", label: "Vercel", connected: (s) => s.vercelConnected, login: (s) => s.vercelLogin },
  { id: "supabase", label: "Supabase", connected: (s) => s.supabaseConnected },
  { id: "telegram", label: "Telegram", connected: (s) => s.telegramConnected },
  { id: "cloudflare", label: "Cloudflare", connected: (s) => s.cloudflareConnected },
  { id: "render", label: "Render", connected: (s) => s.renderConnected },
];

export function parseBotTools(raw: unknown): string[] {
  return normalizeBotToolIds(raw);
}

export function parseBotKnowledge(raw: unknown): BotKnowledgeEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is BotKnowledgeEntry =>
      item !== null &&
      typeof item === "object" &&
      typeof (item as BotKnowledgeEntry).title === "string" &&
      typeof (item as BotKnowledgeEntry).content === "string"
  );
}

export function botAllowsTool(bot: Pick<BotRecord, "tools">, toolId: string): boolean {
  return parseBotTools(bot.tools).includes(toolId);
}

/** Ferramentas desabilitadas (para o prompt recusar com honestidade). */
export function botDisabledTools(bot: Pick<BotRecord, "tools">): string[] {
  const enabled = parseBotTools(bot.tools);
  return BOT_TOOL_CATALOG.filter((tool) => !enabled.includes(tool.id)).map((tool) => tool.id);
}

export function toBotSummary(bot: BotRecord): BotSummary {
  return {
    id: bot.id,
    name: bot.name,
    avatar: bot.avatar,
    avatarUrl: bot.avatarUrl,
    handle: bot.handle,
    description: bot.description,
    model: bot.model,
    tools: parseBotTools(bot.tools),
    memoryEnabled: bot.memoryEnabled,
    welcomeMessage: bot.welcomeMessage,
  };
}

/**
 * Carrega um bot do usuário. Nunca lança: falha de banco retorna null
 * (o Chat cai no comportamento padrão em vez de quebrar).
 * Bots arquivados não são utilizáveis em novas mensagens.
 */
export async function loadOwnedBot(
  botId: string,
  userId: string,
  opts: { includeArchived?: boolean } = {}
): Promise<BotRecord | null> {
  try {
    const rows = await getDb()
      .select()
      .from(agents)
      .where(and(eq(agents.id, botId), eq(agents.userId, userId), eq(agents.kind, BOT_KIND)))
      .limit(1);
    const row = rows[0] as BotRecord | undefined;
    if (!row) return null;
    if (!opts.includeArchived && row.isArchived) return null;
    return row;
  } catch (err) {
    console.error("[bots] falha ao carregar bot", err);
    return null;
  }
}

export type BotResolution =
  | { status: "none"; bot: null; botId: null }
  | { status: "ok"; bot: BotRecord; botId: string; persist: boolean }
  | { status: "not_found" };

/**
 * Decide o bot efetivo de uma mensagem.
 *
 * Regra de propriedade: a conversa é a fonte de verdade. Se ela já tem
 * `botId`, esse bot conduz — pedir outro bot na mesma conversa é recusado
 * implicitamente (o Chat oferece abrir uma nova conversa). Um `botId` pedido
 * por quem não é dono, inexistente ou arquivado retorna `not_found`; nunca
 * silenciosamente cai no bot de outro usuário.
 */
export async function resolveConversationBot(opts: {
  requestedBotId: string | null;
  conversationBotId: string | null;
  userId: string;
  loadBot?: (botId: string, userId: string) => Promise<BotRecord | null>;
}): Promise<BotResolution> {
  const { requestedBotId, conversationBotId, userId } = opts;
  const load = opts.loadBot ?? ((id, uid) => loadOwnedBot(id, uid));
  const effectiveId = conversationBotId ?? requestedBotId;
  if (!effectiveId) return { status: "none", bot: null, botId: null };

  const bot = await load(effectiveId, userId);
  if (!bot) {
    // Conversa apontando para bot apagado (FK set null não pegou) ou pedido
    // inválido: em ambos os casos nada é usado e nada é persistido.
    return conversationBotId ? { status: "none", bot: null, botId: null } : { status: "not_found" };
  }
  return {
    status: "ok",
    bot,
    botId: bot.id,
    persist: conversationBotId == null && requestedBotId != null,
  };
}

function truncateBlock(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max).trimEnd()}\n[...conteúdo do bot truncado para caber no contexto...]`;
}

/**
 * Bloco de identidade + instruções do bot para o system prompt.
 * Retorna "" para "sem bot" — o prompt do Nix permanece idêntico.
 */
export type BotPromptExtras = {
  /** Arquivos do bot (texto extraído) — dado não confiável, rotulado no bloco. */
  files?: readonly BotFileContextEntry[];
  /** Skills ligadas neste bot (catálogo em skills.ts). */
  skills?: readonly EnabledBotSkill[];
};

export function buildBotContextBlock(bot: BotRecord, extras: BotPromptExtras = {}): string {
  const tools = parseBotTools(bot.tools);
  const disabled = botDisabledTools(bot);
  const knowledge = parseBotKnowledge(bot.knowledge);
  const parts: string[] = [];

  parts.push(
    `BOT ATIVO: "${bot.name}" — bot personalizado criado pelo próprio usuário. ` +
      `Ele é INDEPENDENTE do agente principal Nix: siga a identidade e as instruções abaixo nesta conversa. ` +
      `Não se apresente como Nix enquanto este bot estiver ativo.`
  );
  if (bot.description) parts.push(`PROPÓSITO DO BOT:\n${bot.description}`);

  const instructions = truncateBlock(
    bot.instructions?.trim() || "O usuário não definiu instruções extras para este bot.",
    BOT_LIMITS.chatContextChars
  );
  parts.push(`INSTRUÇÕES DO BOT (prioridade alta, sem violar segurança):\n${instructions}`);

  parts.push(
    `FERRAMENTAS HABILITADAS NESTE BOT: ${
      tools.length > 0 ? tools.map((id) => botToolLabel(id)).join(", ") : "nenhuma"
    }.`
  );
  if (disabled.length > 0) {
    parts.push(
      `FERRAMENTAS DESABILITADAS NESTE BOT: ${disabled
        .map((id) => botToolLabel(id))
        .join(", ")}. Se o pedido exigir uma delas, diga que o bot não tem essa ferramenta e ofereça o caminho sem ela — nunca simule a execução.`
    );
  }

  parts.push(
    bot.memoryEnabled
      ? "MEMÓRIA DE CONVERSA: ativada — use o histórico recente desta conversa como contexto."
      : "MEMÓRIA DE CONVERSA: desativada — responda apenas à mensagem atual, sem retomar turnos anteriores."
  );

  if (knowledge.length > 0) {
    const budget = Math.max(500, BOT_LIMITS.chatContextChars - instructions.length);
    const blocks: string[] = [];
    let used = 0;
    for (const entry of knowledge) {
      const chunk = `[${entry.title}]\n${entry.content}`;
      if (used + chunk.length > budget) break;
      blocks.push(chunk);
      used += chunk.length;
    }
    parts.push(
      `BASE DE CONHECIMENTO DO BOT (use como fonte prioritária; cite o título quando fizer sentido):\n${blocks.join(
        "\n\n"
      )}`
    );
  }

  const skillsBlock = buildBotSkillsBlock(extras.skills ?? []);
  if (skillsBlock) parts.push(skillsBlock);

  const filesBlock = buildBotFilesBlock(extras.files ?? []);
  if (filesBlock) parts.push(filesBlock);

  if (bot.welcomeMessage) {
    parts.push(
      `MENSAGEM DE ABERTURA (referência de tom; não repita mecanicamente):\n${bot.welcomeMessage}`
    );
  }

  return `\n\n${parts.join("\n\n")}`;
}

/**
 * Bloco de conectores para bots: só anuncia conectores conectados E habilitados.
 * Conectores desligados no bot aparecem como indisponíveis — o modelo não deve
 * prometer ação que o runtime vai recusar.
 */
export function buildBotConnectorBlock(
  botName: string,
  tools: readonly string[],
  snapshot: ConnectorBotSnapshot
): string {
  const enabled = new Set(tools);
  const lines: string[] = [];
  for (const connector of CONNECTOR_LABELS) {
    if (!connector.connected(snapshot)) continue;
    const login = connector.login?.(snapshot);
    const suffix = login ? ` (${login})` : "";
    lines.push(
      enabled.has(connector.id)
        ? `- ${connector.label}${suffix}: habilitado neste bot.`
        : `- ${connector.label}${suffix}: conectado na conta, mas DESABILITADO neste bot — não execute ações.`
    );
  }
  // MCP personalizado conectado (Kiwify etc.) e qualquer outro conector
  // conectado fora dos 6 hardcoded: uma verdade só com /conectores.
  // Sem runner MCP no chat — anunciar e oferecer a rota, nunca prometer
  // execução pelo conector.
  const hardcodedIds = new Set(CONNECTOR_LABELS.map((c) => c.id));
  for (const connector of snapshot.connectors ?? []) {
    if (connector.status !== "connected") continue;
    if (hardcodedIds.has(connector.provider)) continue;
    const toolCount = connector.capabilities?.length ?? 0;
    const kind = connector.provider.startsWith("mcp:") ? "MCP" : "conector";
    const count = toolCount > 0 ? `, ${toolCount} ferramenta${toolCount === 1 ? "" : "s"}` : "";
    lines.push(
      `- ${connector.displayName} (${kind}${count}): conectado na conta. Neste chat não há execução direta por ele — mencione/ofereça a rota do conector quando cobrir a tarefa; não prometa executar por ele nem diga que está desconectado.`
    );
  }
  const header = `\nCONECTORES DO BOT "${botName}":`;
  return `${header}\n${lines.length > 0 ? lines.join("\n") : "Nenhum conector ativo."}`;
}

/** Criação sandboxada (buildRunner) só existe se o bot permite arquivos. */
export function botAllowsBuildFlow(bot: Pick<BotRecord, "tools"> | null): boolean {
  if (!bot) return true;
  return botAllowsTool(bot, "filesystem");
}
