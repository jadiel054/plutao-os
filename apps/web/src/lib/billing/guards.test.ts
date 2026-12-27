import { describe, expect, it } from "vitest";
import {
  checkoutIdempotencyKey,
  customerIdempotencyKey,
  decideSubscriptionEvent,
  hasBlockingSubscription,
} from "./guards";

describe("hasBlockingSubscription", () => {
  it("bloqueia assinatura ativa/trial/past_due", () => {
    for (const status of ["active", "trialing", "past_due", "unpaid", "incomplete"]) {
      expect(hasBlockingSubscription([{ status }])).toBe(true);
    }
  });
  it("não bloqueia cancelada/expirada (reassinatura legítima)", () => {
    expect(hasBlockingSubscription([{ status: "canceled" }])).toBe(false);
    expect(hasBlockingSubscription([{ status: "incomplete_expired" }])).toBe(false);
    expect(hasBlockingSubscription([])).toBe(false);
  });
});

describe("idempotency keys", () => {
  it("customer é determinístico por usuário", () => {
    expect(customerIdempotencyKey("u1")).toBe(customerIdempotencyKey("u1"));
    expect(customerIdempotencyKey("u1")).not.toBe(customerIdempotencyKey("u2"));
  });
  it("checkout: duplo clique na janela = mesma chave; janela seguinte = nova", () => {
    const base = { userId: "u1", planSlug: "founder_19", priceId: "price_1" };
    const t0 = 1_700_000_000_000;
    expect(checkoutIdempotencyKey({ ...base, nowMs: t0 })).toBe(
      checkoutIdempotencyKey({ ...base, nowMs: t0 + 60_000 }),
    );
    expect(checkoutIdempotencyKey({ ...base, nowMs: t0 })).not.toBe(
      checkoutIdempotencyKey({ ...base, nowMs: t0 + 11 * 60_000 }),
    );
    expect(checkoutIdempotencyKey({ ...base, nowMs: t0 })).not.toBe(
      checkoutIdempotencyKey({ ...base, planSlug: "founder_29", nowMs: t0 }),
    );
  });
});

describe("decideSubscriptionEvent", () => {
  it("deleted de assinatura velha não rebaixa quem assinou de novo", () => {
    expect(
      decideSubscriptionEvent({
        currentSubscriptionId: "sub_nova",
        eventSubscriptionId: "sub_velha",
        grantsPlan: false,
        eventCreatedSec: 200,
        lastAppliedCreatedSec: 100,
      }),
    ).toEqual({ apply: false, reason: "stale_other_subscription" });
  });
  it("deleted da assinatura atual rebaixa (cancelamento legítimo)", () => {
    expect(
      decideSubscriptionEvent({
        currentSubscriptionId: "sub_atual",
        eventSubscriptionId: "sub_atual",
        grantsPlan: false,
        eventCreatedSec: 200,
        lastAppliedCreatedSec: 100,
      }),
    ).toEqual({ apply: true });
  });
  it("evento mais velho que o último aplicado é ignorado", () => {
    expect(
      decideSubscriptionEvent({
        currentSubscriptionId: "sub_atual",
        eventSubscriptionId: "sub_atual",
        grantsPlan: true,
        eventCreatedSec: 50,
        lastAppliedCreatedSec: 100,
      }),
    ).toEqual({ apply: false, reason: "older_than_applied" });
  });
  it("assinatura nova ativa mais recente é adotada", () => {
    expect(
      decideSubscriptionEvent({
        currentSubscriptionId: "sub_velha",
        eventSubscriptionId: "sub_nova",
        grantsPlan: true,
        eventCreatedSec: 300,
        lastAppliedCreatedSec: 100,
      }),
    ).toEqual({ apply: true });
  });
  it("primeiro evento sem histórico aplica", () => {
    expect(
      decideSubscriptionEvent({
        currentSubscriptionId: null,
        eventSubscriptionId: "sub_1",
        grantsPlan: true,
        eventCreatedSec: 100,
        lastAppliedCreatedSec: null,
      }),
    ).toEqual({ apply: true });
  });
});
