/**
 * Duplicação de bot: copia a configuração inteira (instruções, ferramentas,
 * conhecimento, modelo, memória, abertura) para um NOVO bot do mesmo dono.
 * Favorito/arquivo não são herdados: a cópia nasce ativa e fora dos favoritos.
 */
import { BOT_KIND, BOT_LIMITS, serializeBotToolIds } from "./constants";
import { parseBotKnowledge, parseBotTools, type BotRecord } from "./context";

const COPY_SUFFIX = " (cópia)";

export function duplicateBotName(name: string): string {
  const clean = name.trim() || "Bot";
  const budget = Math.max(2, BOT_LIMITS.name - COPY_SUFFIX.length);
  return `${clean.slice(0, budget).trimEnd()}${COPY_SUFFIX}`;
}

export type BotDuplicateValues = {
  userId: string;
  kind: string;
  name: string;
  description: string | null;
  avatar: string | null;
  instructions: string | null;
  tools: string[];
  knowledge: unknown;
  model: string | null;
  memoryEnabled: boolean;
  welcomeMessage: string | null;
  status: string;
  isFavorite: boolean;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export function buildBotDuplicateValues(
  bot: BotRecord,
  userId: string,
  opts: { name?: string; now?: Date } = {}
): BotDuplicateValues {
  const now = opts.now ?? new Date();
  const requested = opts.name?.trim();
  const name = requested
    ? requested.slice(0, BOT_LIMITS.name)
    : duplicateBotName(bot.name);
  return {
    userId,
    kind: BOT_KIND,
    name,
    description: bot.description,
    avatar: bot.avatar,
    instructions: bot.instructions,
    tools: serializeBotToolIds(bot.tools),
    knowledge: parseBotKnowledge(bot.knowledge),
    model: bot.model,
    memoryEnabled: bot.memoryEnabled,
    welcomeMessage: bot.welcomeMessage,
    status: "active",
    isFavorite: false,
    isArchived: false,
    createdAt: now,
    updatedAt: now,
  };
}
