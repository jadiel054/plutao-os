import { reportServerError } from "@/lib/observability/errorReporter";
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { requireUser, AuthError } from "@/lib/auth/session";
import { getStripe, getAppUrl } from "@/lib/billing/stripe";
import {
  isCheckoutPlanSlug,
  getCheckoutPlan,
  resolveStripePriceId,
} from "@/lib/billing/plans";
import {
  checkoutIdempotencyKey,
  customerIdempotencyKey,
  hasBlockingSubscription,
} from "@/lib/billing/guards";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireUser();
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json(
        { error: "Faça login para assinar um plano.", code: "UNAUTHORIZED" },
        { status: 401 }
      );
    }
    reportServerError("billing.checkout.auth", err);
    return NextResponse.json({ error: "Erro de autenticação." }, { status: 500 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const planSlug = body.planSlug;

    if (!isCheckoutPlanSlug(planSlug)) {
      return NextResponse.json(
        { error: "Plano inválido. Use founder_19, founder_29 ou founder_39." },
        { status: 400 }
      );
    }

    const catalog = getCheckoutPlan(planSlug);
    let priceId: string;
    try {
      priceId = resolveStripePriceId(planSlug);
    } catch (e) {
      reportServerError("billing.checkout.price_env", e);
      return NextResponse.json(
        { error: "Billing ainda não configurado neste ambiente." },
        { status: 503 }
      );
    }

    if (!process.env.STRIPE_SECRET_KEY?.trim()) {
      return NextResponse.json(
        { error: "Billing ainda não configurado neste ambiente." },
        { status: 503 }
      );
    }

    const db = getDb();
    const stripe = getStripe();
    const appUrl = getAppUrl();

    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        stripeCustomerId: users.stripeCustomerId,
      })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return NextResponse.json({ error: "Usuário não encontrado." }, { status: 404 });
    }

    let customerId = row.stripeCustomerId;
    if (!customerId) {
      const customer = await stripe.customers.create(
        {
          email: row.email,
          name: row.name ?? undefined,
          metadata: { userId: row.id },
        },
        { idempotencyKey: customerIdempotencyKey(row.id) },
      );
      customerId = customer.id;
      await db
        .update(users)
        .set({ stripeCustomerId: customerId, updatedAt: new Date() })
        .where(eq(users.id, row.id));
    }

    // Anti-dupla-assinatura (C4): se o customer já tem assinatura
    // ativa/trial/pendente no Stripe, não cria outra — mesmo que o webhook
    // ainda não tenha gravado stripeSubscriptionId no banco.
    const existing = await stripe.subscriptions.list({
      customer: customerId,
      status: "all",
      limit: 20,
    });
    if (hasBlockingSubscription(existing.data)) {
      return NextResponse.json(
        {
          error: "Você já tem uma assinatura ativa. Gerencie pelo portal de cobrança.",
          code: "ALREADY_SUBSCRIBED",
        },
        { status: 409 },
      );
    }

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      client_reference_id: row.id,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${appUrl}/planos/sucesso?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${appUrl}/planos?canceled=1`,
      metadata: {
        userId: row.id,
        planSlug: catalog.slug,
        planId: catalog.planId,
      },
      subscription_data: {
        metadata: {
          userId: row.id,
          planSlug: catalog.slug,
          planId: catalog.planId,
        },
      },
    }, {
      idempotencyKey: checkoutIdempotencyKey({
        userId: row.id,
        planSlug: catalog.slug,
        priceId,
        nowMs: Date.now(),
      }),
    });

    if (!session.url) {
      return NextResponse.json(
        { error: "Stripe não retornou URL de checkout." },
        { status: 502 }
      );
    }

    return NextResponse.json({ url: session.url });
  } catch (err) {
    reportServerError("billing.checkout", err);
    return NextResponse.json(
      { error: "Falha ao iniciar checkout." },
      { status: 500 }
    );
  }
}
