/**
 * Resumo real de ferramentas de um bot — derivação única para /bots,
 * seletor do chat e sala.
 *
 * A allowlist (`agents.tools`) não é tudo que o bot faz: o Bot Loja
 * nasce sem tools gravadas (lazy-create em storeChat) mas executa de
 * verdade coleta no Mercado Livre, roteiros e fila de vídeos pelo
 * executor próprio. Mostrar "Somente conversa" para ele era mentira
 * de superfície (bateria 2026-12-19). Aqui as capacidades reais do
 * executor entram nomeadas, sem fingir que estão na allowlist:
 * `allowlistLabels` continua sendo só o que o runtime libera.
 */
import { botAllowsComputer, botToolLabel, normalizeBotToolIds } from "./constants";

export type BotToolSummary = {
  /** Ferramentas da allowlist (rótulos), na ordem do catálogo. */
  allowlistLabels: string[];
  /** Capacidades reais fora da allowlist (executor próprio). */
  executorLabels: string[];
  /** Tudo que o bot realmente faz, sem duplicar. */
  labels: string[];
  count: number;
  /** true só quando não há ferramenta nenhuma — nunca com count > 0. */
  onlyConversation: boolean;
  /** "Somente conversa" ou "N ferramenta(s)". */
  summaryLabel: string;
  isStoreBot: boolean;
};

/** Capacidades reais do executor do Bot Loja (F1–F6), fora da allowlist. */
export const STORE_BOT_EXECUTOR_LABELS: readonly string[] = [
  "Coleta Mercado Livre",
  "Roteiros e fila de vídeos",
  "Publicação assistida (mandato + aprovação)",
  "Link de afiliado: etapa manual sua",
];

export function isStoreBotIdentity(bot: {
  name?: string | null;
  handle?: string | null;
}): boolean {
  return (bot.handle?.startsWith("bot-loja") ?? false) || bot.name === "Bot Loja";
}

export function deriveBotToolSummary(bot: {
  name?: string | null;
  handle?: string | null;
  tools?: unknown;
}): BotToolSummary {
  const allowlistIds = normalizeBotToolIds(bot.tools);
  if (botAllowsComputer(bot.tools) && !allowlistIds.includes("computer")) {
    allowlistIds.push("computer");
  }
  const allowlistLabels = allowlistIds.map(botToolLabel);
  const store = isStoreBotIdentity(bot);
  const executorLabels = store ? [...STORE_BOT_EXECUTOR_LABELS] : [];
  const labels = [...allowlistLabels];
  for (const label of executorLabels) {
    if (!labels.includes(label)) labels.push(label);
  }
  const count = labels.length;
  return {
    allowlistLabels,
    executorLabels,
    labels,
    count,
    onlyConversation: count === 0,
    summaryLabel:
      count === 0 ? "Somente conversa" : `${count} ferramenta${count === 1 ? "" : "s"}`,
    isStoreBot: store,
  };
}
