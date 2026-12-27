import { NextRequest, NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { users, billingEvents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getStripe } from "@/lib/billing/stripe";
import { planIdFromStripePriceId } from "@/lib/billing/plans";
import { planFieldForBillingEvent } from "@/lib/billing/entitlement";
import { decideSubscriptionEvent } from "@/lib/billing/guards";
import type Stripe from "stripe";
import { reportServerError } from "@/lib/observability/errorReporter";

export const runtime = "nodejs";

async function updateBillingIdentity(
  db: ReturnType<typeof getDb>,
  userId: string,
  update: { plan: Parameters<typeof planFieldForBillingEvent>[0]; stripeCustomerId?: string | null; stripeSubscriptionId?: string | null },
) {
  const current = await db
    .select({ planLocked: users.planLocked })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const planFields = planFieldForBillingEvent(update.plan, current[0]?.planLocked === true);
  await db
    .update(users)
    .set({
      ...planFields,
      ...(update.stripeCustomerId !== undefined ? { stripeCustomerId: update.stripeCustomerId } : {}),
      ...(update.stripeSubscriptionId !== undefined ? { stripeSubscriptionId: update.stripeSubscriptionId } : {}),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

/** Último evento de assinatura já aplicado ao usuário (created do Stripe, seg). */
async function lastAppliedCreatedSec(
  db: ReturnType<typeof getDb>,
  userId: string,
  excludeEventId: string,
): Promise<number | null> {
  const rows = await db
    .select({
      created: sql<number | null>`max((${billingEvents.payload}->>'created')::bigint)`,
    })
    .from(billingEvents)
    .where(
      sql`${billingEvents.stripeEventId} <> ${excludeEventId}
        and ${billingEvents.type} in ('checkout.session.completed','customer.subscription.updated','customer.subscription.deleted')
        and coalesce(${billingEvents.payload}->'data'->'object'->'metadata'->>'userId', ${billingEvents.payload}->'data'->'object'->>'client_reference_id') = ${userId}`,
    );
  const v = rows[0]?.created;
  return v === null || v === undefined ? null : Number(v);
}

async function currentSubscriptionId(
  db: ReturnType<typeof getDb>,
  userId: string,
): Promise<string | null> {
  const rows = await db
    .select({ stripeSubscriptionId: users.stripeSubscriptionId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.stripeSubscriptionId ?? null;
}

export async function POST(req: NextRequest) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    return NextResponse.json(
      { error: "Stripe webhook não configurado.", code: "STRIPE_NOT_CONFIGURED" },
      { status: 501 }
    );
  }

  const sig = req.headers.get("stripe-signature");
  if (!sig) {
    return NextResponse.json({ error: "Assinatura ausente." }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    const rawBody = await req.text();
    const stripe = getStripe();
    event = stripe.webhooks.constructEvent(rawBody, sig, webhookSecret);
  } catch (err) {
    reportServerError("billing.webhook.signature", err, { severity: "warn" });
    return NextResponse.json({ error: "Assinatura inválida." }, { status: 400 });
  }

  const db = getDb();

  // Idempotência atômica (C2): claim insert-first com unique. Duas entregas
  // simultâneas: só uma processa. Falha no processamento apaga o claim e
  // responde 500 para o retry do Stripe reprocessar de verdade.
  try {
    const claimed = await db
      .insert(billingEvents)
      .values({
        stripeEventId: event.id,
        type: event.type,
        payload: event as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing({ target: billingEvents.stripeEventId })
      .returning({ id: billingEvents.id });
    if (claimed.length === 0) {
      return NextResponse.json({ received: true, duplicate: true });
    }
  } catch (err) {
    reportServerError("billing.webhook.claim", err);
    return NextResponse.json({ error: "Falha ao verificar evento." }, { status: 500 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        const userId =
          session.metadata?.userId || session.client_reference_id || null;
        if (!userId) {
          console.warn("[billing/webhook] checkout sem userId", session.id);
          break;
        }

        const subscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id ?? null;
        const customerId =
          typeof session.customer === "string"
            ? session.customer
            : session.customer?.id ?? null;

        let planId = session.metadata?.planId || "caronte";
        if (subscriptionId) {
          try {
            const stripe = getStripe();
            const sub = await stripe.subscriptions.retrieve(subscriptionId);
            const priceId = sub.items.data[0]?.price?.id;
            if (priceId) {
              planId = planIdFromStripePriceId(priceId);
            }
          } catch (e) {
            console.warn("[billing/webhook] retrieve sub failed", e);
          }
        }

        if (subscriptionId) {
          const decision = decideSubscriptionEvent({
            currentSubscriptionId: await currentSubscriptionId(db, userId),
            eventSubscriptionId: subscriptionId,
            grantsPlan: true,
            eventCreatedSec: event.created,
            lastAppliedCreatedSec: await lastAppliedCreatedSec(db, userId, event.id),
          });
          if (!decision.apply) {
            console.warn("[billing/webhook] checkout ignorado", decision.reason, session.id);
            break;
          }
        }
        await updateBillingIdentity(db, userId, {
          plan: planId as Parameters<typeof planFieldForBillingEvent>[0],
          ...(customerId ? { stripeCustomerId: customerId } : {}),
          ...(subscriptionId ? { stripeSubscriptionId: subscriptionId } : {}),
        });
        break;
      }

      case "customer.subscription.updated": {
        const sub = event.data.object as Stripe.Subscription;
        const userId = sub.metadata?.userId;
        const priceId = sub.items.data[0]?.price?.id;
        const customerId =
          typeof sub.customer === "string" ? sub.customer : sub.customer?.id;

        let targetUserId = userId;
        if (!targetUserId && customerId) {
          const found = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.stripeCustomerId, customerId))
            .limit(1);
          targetUserId = found[0]?.id;
        }
        if (!targetUserId) {
          console.warn("[billing/webhook] subscription.updated sem user", sub.id);
          break;
        }

        const active = sub.status === "active" || sub.status === "trialing";
        const planId =
          active && priceId ? planIdFromStripePriceId(priceId) : "orbita_livre";
        const decision = decideSubscriptionEvent({
          currentSubscriptionId: await currentSubscriptionId(db, targetUserId),
          eventSubscriptionId: sub.id,
          grantsPlan: active,
          eventCreatedSec: event.created,
          lastAppliedCreatedSec: await lastAppliedCreatedSec(db, targetUserId, event.id),
        });
        if (!decision.apply) {
          console.warn("[billing/webhook] updated ignorado", decision.reason, sub.id);
          break;
        }

        await updateBillingIdentity(db, targetUserId, {
          plan: planId,
          stripeSubscriptionId: active ? sub.id : null,
        });
        break;
      }

      case "customer.subscription.deleted": {
        const sub = event.data.object as Stripe.Subscription;
        const userId = sub.metadata?.userId;
        const customerId =
          typeof sub.customer === "string" ? sub.customer : sub.customer?.id;

        let targetUserId = userId;
        if (!targetUserId && customerId) {
          const found = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.stripeCustomerId, customerId))
            .limit(1);
          targetUserId = found[0]?.id;
        }
        if (!targetUserId) break;
        const decision = decideSubscriptionEvent({
          currentSubscriptionId: await currentSubscriptionId(db, targetUserId),
          eventSubscriptionId: sub.id,
          grantsPlan: false,
          eventCreatedSec: event.created,
          lastAppliedCreatedSec: await lastAppliedCreatedSec(db, targetUserId, event.id),
        });
        if (!decision.apply) {
          console.warn("[billing/webhook] deleted ignorado", decision.reason, sub.id);
          break;
        }

        await updateBillingIdentity(db, targetUserId, {
          plan: "orbita_livre",
          stripeSubscriptionId: null,
        });
        break;
      }

      case "invoice.payment_failed": {
        const invoice = event.data.object as Stripe.Invoice;
        // Pagamento falho deixa de ser invisível (auditoria C8/M6):
        // warn estruturado contável, sem identificador de cliente no log.
        reportServerError("billing.webhook.payment_failed", new Error("invoice.payment_failed"), {
          severity: "warn",
          context: { attempt: invoice.attempt_count ?? null },
        });
        break;
      }

      default:
        break;
    }
  } catch (err) {
    reportServerError("billing.webhook.process", err, { context: { eventType: event.type } });
    // Apaga o claim: Stripe reenvia e reprocessamos de verdade.
    await db
      .delete(billingEvents)
      .where(eq(billingEvents.stripeEventId, event.id))
      .catch(() => undefined);
    return NextResponse.json({ error: "Falha ao processar evento." }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
