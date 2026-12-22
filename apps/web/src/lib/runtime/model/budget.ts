import type { ModelConfig, ModelMessage } from "./types";

/**
 * Orçamento de payload por rota (PR-3, um caminho de modelo).
 *
 * Causa provada em produção (2026-12-22, logs da função): o chat
 * principal enviava ~20,8 mil tokens para a Groq, cujo limite é
 * 8.000 TPM — primária (gpt-oss-120b) e contingência (gpt-oss-20b)
 * recebiam o MESMO payload gigante e morriam igual, enquanto a sala
 * do bot, com payload pequeno, respondia. Sem orçamento, trocar de
 * rota não resgata falha de payload.
 *
 * Regra única para TODOS os caminhos (texto, navegador, sala,
 * missão, live): antes de enviar, o payload é ajustado ao teto da
 * rota escolhida — preservando system prompt (cabeça+cauda), a
 * última mensagem do usuário e o histórico mais recente; o miolo
 * antigo é descartado/truncado com marcador honesto.
 */

/** Teto total (entrada+conclusão) da rota Groq free/on_demand: 8.000 TPM. */
export const GROQ_ROUTE_TOTAL_TOKEN_BUDGET = 7_500;
/** Conclusão máxima pedida à Groq: reserva entrada dentro dos 8.000 TPM. */
export const GROQ_MAX_COMPLETION_TOKENS = 2_048;

const CHARS_PER_TOKEN = 3.5;
const IMAGE_PART_TOKENS = 1_000;
const TRUNCATION_MARKER = "\n[...contexto reduzido para caber no limite da rota...]\n";

export function isGroqRoute(config: Pick<ModelConfig, "baseUrl">): boolean {
  return /(^|\.)api\.groq\.com/i.test(config.baseUrl) || config.baseUrl.includes("api.groq.com");
}

/** Teto de conclusão efetivo: na Groq, limitado para caber no TPM. */
export function effectiveMaxCompletionTokens(
  config: Pick<ModelConfig, "baseUrl" | "model">,
  requested?: number
): number {
  const fallback = config.model.includes("gpt-oss") ? 4096 : 1024;
  const wanted = requested ?? fallback;
  if (isGroqRoute(config)) return Math.min(wanted, GROQ_MAX_COMPLETION_TOKENS);
  return wanted;
}

/** Orçamento de tokens de ENTRADA da rota, já reservando a conclusão. */
export function routeInputTokenBudget(
  config: ModelConfig,
  requestedMaxCompletionTokens?: number
): number {
  const completion = effectiveMaxCompletionTokens(config, requestedMaxCompletionTokens);
  if (isGroqRoute(config)) {
    return Math.max(1_200, GROQ_ROUTE_TOTAL_TOKEN_BUDGET - completion);
  }
  if (config.provider === "gemini") return 100_000;
  if (config.provider === "xai") return 60_000;
  if (config.baseUrl.includes("openrouter.ai")) return 48_000;
  if (config.baseUrl.includes("api.openai.com")) return 60_000;
  return 24_000;
}

export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function estimateMessageTokens(message: ModelMessage): number {
  if (typeof message.content === "string") return estimateTextTokens(message.content) + 4;
  return (
    message.content.reduce(
      (sum, part) =>
        sum + (part.type === "text" ? estimateTextTokens(part.text) : IMAGE_PART_TOKENS),
      0
    ) + 4
  );
}

export function estimateMessagesTokens(messages: ModelMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
}

function truncateMiddle(text: string, maxTokens: number): string {
  const maxChars = Math.max(0, Math.floor(maxTokens * CHARS_PER_TOKEN));
  if (text.length <= maxChars) return text;
  if (maxChars <= TRUNCATION_MARKER.length + 40) {
    return text.slice(0, Math.max(0, maxChars));
  }
  const room = maxChars - TRUNCATION_MARKER.length;
  const head = Math.floor(room * 0.6);
  const tail = room - head;
  return text.slice(0, head) + TRUNCATION_MARKER + text.slice(text.length - tail);
}

function fitMessage(message: ModelMessage, maxTokens: number): ModelMessage {
  if (typeof message.content === "string") {
    return { ...message, content: truncateMiddle(message.content, Math.max(0, maxTokens - 4)) };
  }
  // Multimodal: imagens ficam (são o pedido); textos truncam no miolo.
  const imageTokens = message.content.filter((p) => p.type !== "text").length * IMAGE_PART_TOKENS;
  const textBudget = Math.max(0, maxTokens - 4 - imageTokens);
  const textParts = message.content.filter((p) => p.type === "text");
  const perPart = textParts.length ? Math.floor(textBudget / textParts.length) : 0;
  return {
    ...message,
    content: message.content.map((part) =>
      part.type === "text" ? { ...part, text: truncateMiddle(part.text, perPart) } : part
    ),
  };
}

export type BudgetFit = {
  messages: ModelMessage[];
  originalTokens: number;
  fittedTokens: number;
  budgetTokens: number;
  reduced: boolean;
};

/**
 * Ajusta o payload ao orçamento da rota. Preserva, nesta ordem:
 * system prompt, última mensagem do usuário, histórico recente.
 * Sem redução necessária, devolve as mensagens intactas.
 */
export function fitMessagesToBudget(messages: ModelMessage[], budgetTokens: number): BudgetFit {
  const originalTokens = estimateMessagesTokens(messages);
  if (originalTokens <= budgetTokens || messages.length === 0) {
    return {
      messages,
      originalTokens,
      fittedTokens: originalTokens,
      budgetTokens,
      reduced: false,
    };
  }

  const systemIndex = messages.findIndex((m) => m.role === "system");
  const system = systemIndex >= 0 ? messages[systemIndex] : null;
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }
  const lastUser = lastUserIndex >= 0 ? messages[lastUserIndex] : null;

  // Pedido atual reserva até 35% (ou o tamanho real, se menor) e o
  // system usa o resto — identidade/regras e o pedido nunca somem;
  // quem cede primeiro é o histórico antigo.
  const lastUserCost = lastUser ? estimateMessageTokens(lastUser) : 0;
  const lastUserReserve = lastUser
    ? Math.min(lastUserCost, Math.max(300, Math.floor(budgetTokens * 0.35)))
    : 0;
  const systemBudget = system ? budgetTokens - lastUserReserve : 0;
  const fittedSystem = system ? fitMessage(system, systemBudget) : null;
  const systemUsed = fittedSystem ? estimateMessageTokens(fittedSystem) : 0;

  const lastUserBudget = Math.max(300, budgetTokens - systemUsed);
  const fittedLastUser = lastUser ? fitMessage(lastUser, lastUserBudget) : null;
  const lastUserUsed = fittedLastUser ? estimateMessageTokens(fittedLastUser) : 0;

  let remaining = budgetTokens - systemUsed - lastUserUsed;
  const keptHistory: ModelMessage[] = [];
  if (remaining > 0) {
    for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
      if (i === systemIndex || i === lastUserIndex) continue;
      const candidate = messages[i];
      const cost = estimateMessageTokens(candidate);
      if (cost <= remaining) {
        keptHistory.unshift(candidate);
        remaining -= cost;
      } else if (remaining >= 200) {
        keptHistory.unshift(fitMessage(candidate, remaining));
        remaining = 0;
      }
    }
  }

  const fitted: ModelMessage[] = [
    ...(fittedSystem ? [fittedSystem] : []),
    ...keptHistory,
    ...(fittedLastUser ? [fittedLastUser] : []),
  ];
  return {
    messages: fitted,
    originalTokens,
    fittedTokens: estimateMessagesTokens(fitted),
    budgetTokens,
    reduced: true,
  };
}
