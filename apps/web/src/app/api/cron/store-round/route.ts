/**
 * GET/POST /api/cron/store-round?slot=triage|ranking|closing — gatilho
 * externo das rodadas do Bot Loja (frente do agendamento, 2026-12-11).
 *
 * Problema: o `schedule` do GitHub Actions atrasa e descarta disparos sob
 * carga — pior no topo da hora, que era exatamente o cron antigo
 * (`0 12,17,22 * * *` UTC). Em 2026-12-11 nenhuma das 3 rodadas
 * (09h/14h/19h America/Sao_Paulo) disparou. Este endpoint é a camada
 * independente da fila do GitHub: os Vercel Cron Jobs declarados em
 * `apps/web/vercel.json` (12:00/17:00/22:00 UTC, 1x/dia cada — o limite
 * do plano Hobby) chamam aqui com `Authorization: Bearer <CRON_SECRET>`,
 * e um serviço externo gratuito (ex.: cron-job.org) pode chamar o mesmo
 * endpoint com o mesmo header, se o Jadiel criar a conta.
 *
 * O que ele faz, nesta ordem:
 *   1. Deduplicação: se o slot já rodou OK nas últimas 3h (tentativa do
 *      schedule do GitHub ou rodada manual), responde `skipped: true`
 *      sem disparar nada — as camadas se cobrem sem duplicar rodada.
 *   2. Com token de disparo configurado (`PLUTAO_STORE_DISPATCH_TOKEN`
 *      → `ARTEMIS_GH_PAT` → `GITHUB_TOKEN`, ver storeRunHistory.ts):
 *      workflow_dispatch imediato no browser-worker, modo `dispatched`.
 *   3. Sem token (decisão pendente do Jadiel) ou com recusa do GitHub:
 *      pedido `pending` em `store_run_requests`, consumido pelo worker
 *      na próxima execução — modo `queued`, reportado com honestidade.
 *      Nunca finge que disparou.
 *
 * Sem `?slot=`, resolve pela hora atual com tolerância de disparo
 * atrasado (`resolveStoreSlotWithTolerance`); fora das janelas, 204.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  resolveStoreSlotWithTolerance,
  STORE_SLOTS,
  type StoreSlotId,
} from "@/lib/bots/storeSchedule";
import {
  createStoreRunRequest,
  dispatchStoreRun,
  isStoreDispatchConfigured,
  recentOkStoreRun,
} from "@/lib/bots/storeRunHistory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.get("authorization") === `Bearer ${secret}`);
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const slotParam = new URL(req.url).searchParams.get("slot");
  const slot: StoreSlotId | null = slotParam
    ? (STORE_SLOTS.find((s) => s.id === slotParam)?.id ?? null)
    : (resolveStoreSlotWithTolerance(new Date())?.id ?? null);
  if (slotParam && !slot) {
    return NextResponse.json(
      { ok: false, code: "INVALID_SLOT", message: "Slot inválido: use triage, ranking ou closing." },
      { status: 400 }
    );
  }
  if (!slot) {
    return new NextResponse(null, { status: 204 });
  }

  const alreadyRanAt = await recentOkStoreRun(slot);
  if (alreadyRanAt) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: "ALREADY_RAN_RECENTLY",
      slot,
      alreadyRanAt: alreadyRanAt.toISOString(),
    });
  }

  if (isStoreDispatchConfigured()) {
    const dispatch = await dispatchStoreRun(slot);
    if (dispatch.dispatched) {
      const request = await createStoreRunRequest(slot, "dispatched");
      return NextResponse.json({ ok: true, mode: "dispatched", slot, request }, { status: 202 });
    }
    const request = await createStoreRunRequest(slot, "pending");
    return NextResponse.json(
      {
        ok: true,
        mode: "queued",
        slot,
        request,
        dispatchError: dispatch.error ?? "GITHUB_DISPATCH_FAILED",
      },
      { status: 202 }
    );
  }

  const request = await createStoreRunRequest(slot, "pending");
  return NextResponse.json({ ok: true, mode: "queued", slot, request }, { status: 202 });
}

export async function GET(req: NextRequest) {
  return POST(req);
}
