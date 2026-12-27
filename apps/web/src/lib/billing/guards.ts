/**
 * Guardas anti-cobrança-duplicada e anti-rebaixamento (auditoria 2026-12-25, C2–C4).
 * Funções puras: a rota decide com elas, o teste prova os dois lados.
 */

/** Status Stripe que significam "já existe assinatura cobrando/pendente". */
export const BLOCKING_SUBSCRIPTION_STATUSES = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
]);

export function hasBlockingSubscription(
  subscriptions: Array<{ status: string }>,
): boolean {
  return subscriptions.some((s) => BLOCKING_SUBSCRIPTION_STATUSES.has(s.status));
}

/** Customer determinístico por usuário: retry nunca cria segundo customer. */
export function customerIdempotencyKey(userId: string): string {
  return `plutao-customer-${userId}`;
}

/**
 * Sessão de checkout determinística numa janela curta: duplo clique, duas abas
 * e retry de rede caem na MESMA sessão Stripe; depois da janela, uma nova
 * tentativa legítima (ex.: cancelou e voltou) gera sessão nova.
 */
export const CHECKOUT_IDEMPOTENCY_WINDOW_MS = 10 * 60 * 1000;

export function checkoutIdempotencyKey(input: {
  userId: string;
  planSlug: string;
  priceId: string;
  nowMs: number;
}): string {
  const bucket = Math.floor(input.nowMs / CHECKOUT_IDEMPOTENCY_WINDOW_MS);
  return `plutao-checkout-${input.userId}-${input.planSlug}-${input.priceId}-${bucket}`;
}

export type SubscriptionEventDecision =
  | { apply: true }
  | { apply: false; reason: "stale_other_subscription" | "older_than_applied" };

/**
 * Webhook fora de ordem não rebaixa nem troca a assinatura atual:
 * - evento de assinatura DIFERENTE da atual que rebaixaria (deleted/inativa)
 *   é ignorado: cancelar assinatura velha não derruba quem assinou de novo;
 * - evento mais velho que o último já aplicado para o usuário é ignorado;
 * - assinatura nova ativa mais recente é adotada (reassinatura legítima).
 */
export function decideSubscriptionEvent(input: {
  currentSubscriptionId: string | null;
  eventSubscriptionId: string;
  /** true se o evento concede plano pago (active/trialing/checkout concluído). */
  grantsPlan: boolean;
  eventCreatedSec: number;
  lastAppliedCreatedSec: number | null;
}): SubscriptionEventDecision {
  const isOther =
    input.currentSubscriptionId !== null &&
    input.currentSubscriptionId !== input.eventSubscriptionId;

  if (isOther && !input.grantsPlan) {
    return { apply: false, reason: "stale_other_subscription" };
  }
  if (
    input.lastAppliedCreatedSec !== null &&
    input.eventCreatedSec < input.lastAppliedCreatedSec
  ) {
    return { apply: false, reason: "older_than_applied" };
  }
  return { apply: true };
}
