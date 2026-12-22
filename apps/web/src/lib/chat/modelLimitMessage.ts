/**
 * Mensagem de limite de uso do modelo (PR-3, adendo do Jadiel):
 * profissional, em pt-BR, sem erro cru em inglês nem termo interno
 * (nada de "rate limit", "TPM", "cota", "sonda" ou "transmissões").
 * Explica o que aconteceu, quando volta (quando sabemos) e oferece
 * a ação de conhecer/assinar os planos do Plutão. A mesma mensagem
 * vale nas três superfícies: app/APK, navegador mobile e desktop.
 */

export const MODEL_LIMIT_ACTION = {
  label: "Conhecer os planos do Plutão",
  href: "/planos",
} as const;

export type ModelLimitNotice = {
  title: string;
  message: string;
  action: typeof MODEL_LIMIT_ACTION;
};

/** Limite diário de mensagens do plano atingido. */
export function buildDailyLimitNotice(opts: {
  planLabel: string;
  maxPerDay: number;
}): ModelLimitNotice {
  return {
    title: "Você atingiu o limite de mensagens de hoje",
    message:
      `Seu plano ${opts.planLabel} inclui ${opts.maxPerDay} mensagens por dia, ` +
      "e esse limite foi atingido. Suas mensagens voltam amanhã — ou você pode " +
      "conhecer os planos do Plutão para continuar agora com um limite maior.",
    action: MODEL_LIMIT_ACTION,
  };
}

/** Limite diário dos modelos mais avançados do plano atingido. */
export function buildPremiumLimitNotice(opts: {
  planLabel: string;
  maxPerDay: number;
}): ModelLimitNotice {
  return {
    title: "Você atingiu o limite dos modelos avançados de hoje",
    message:
      `Seu plano ${opts.planLabel} inclui ${opts.maxPerDay} mensagens por dia ` +
      "com os modelos mais avançados, e esse limite foi atingido. Ele volta " +
      "amanhã; até lá, você pode seguir com um modelo padrão no seletor ou " +
      "conhecer os planos do Plutão para ampliar esse limite.",
    action: MODEL_LIMIT_ACTION,
  };
}

/** O erro é limite temporário do provedor (429/TPM/quota)? */
export function isModelLimitError(err: unknown): boolean {
  const status =
    (err as { httpStatus?: unknown; http_status?: unknown; status?: unknown } | null)
      ?.httpStatus ??
    (err as { http_status?: unknown; status?: unknown } | null)?.http_status ??
    (err as { status?: unknown } | null)?.status;
  if (status === 429) return true;
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /rate.?limit|tokens? per minute|\btpm\b|quota|too many requests|request too large/i.test(
    message
  );
}

function retryAfterSeconds(err: unknown): number | null {
  const raw = (err as { retryAfter?: unknown } | null)?.retryAfter;
  const seconds = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

/**
 * Limite temporário do modelo durante um turno: explica sem expor o
 * erro do provedor, diz quando tentar de novo (se o provedor
 * informou) e aponta os planos como caminho para limite maior.
 */
export function buildProviderLimitNotice(err?: unknown): ModelLimitNotice {
  const seconds = err !== undefined ? retryAfterSeconds(err) : null;
  const when =
    seconds !== null
      ? seconds < 90
        ? `Tente novamente em cerca de ${seconds} segundos.`
        : `Tente novamente em cerca de ${Math.ceil(seconds / 60)} minutos.`
      : "Tente novamente em alguns instantes.";
  return {
    title: "Limite temporário de uso do modelo",
    message:
      "O modelo atingiu o limite de uso deste momento e não conseguiu responder " +
      `agora. Seu pedido ficou salvo na conversa. ${when} Se isso acontecer com ` +
      "frequência, os planos do Plutão oferecem limites maiores.",
    action: MODEL_LIMIT_ACTION,
  };
}

/** Texto único para a bolha do chat quando o turno bate no limite. */
export function providerLimitChatMessage(err?: unknown): string {
  const notice = buildProviderLimitNotice(err);
  return `${notice.message} [${notice.action.label}](${notice.action.href})`;
}
