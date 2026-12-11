import { AuthError, requireUser } from "@/lib/auth/session";
import {
  createStoreRunRequest,
  dispatchStoreRun,
  isStoreDispatchConfigured,
} from "@/lib/bots/storeRunHistory";
import type { StoreRunSlotId } from "@/lib/bots/storeRunHistoryView";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCOPE = "api/bots/store/requests";
const SLOTS: StoreRunSlotId[] = ["triage", "ranking", "closing"];

/**
 * POST /api/bots/store/requests — ação do painel: rodar uma rodada manual
 * agora. Corpo: `{ slot: "triage" | "ranking" | "closing" }`.
 *
 * Dois modos, sempre reportados com honestidade no payload:
 *  - `dispatched`: token de disparo configurado → workflow_dispatch
 *    imediato no browser-worker; a rodada aparece no histórico em minutos.
 *  - `queued`: sem token (ou disparo recusado pelo GitHub) → pedido
 *    persistido em `store_run_requests`; o worker roda o slot pedido logo
 *    após a próxima rodada agendada/manual. Nunca finge que disparou.
 *
 * Só usuário autenticado. Sem a migration 0048, o pedido não pode ser
 * registrado: 409 tipado (o disparo direto, se configurado, ainda tenta
 * antes — ele não depende da tabela).
 */
export async function POST(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const body = (await req.json().catch(() => null)) as { slot?: unknown } | null;
    const slot = SLOTS.find((candidate) => candidate === body?.slot);
    if (!slot) {
      return safeJsonResponse(
        {
          ok: false,
          code: "INVALID_SLOT",
          message: "Slot inválido: use triage, ranking ou closing.",
          retryable: false,
          reference,
        },
        400
      );
    }

    if (isStoreDispatchConfigured()) {
      const dispatch = await dispatchStoreRun(slot);
      if (dispatch.dispatched) {
        // Registro best-effort para o painel acompanhar; o disparo já foi.
        const request = await createStoreRunRequest(slot, "dispatched");
        return safeJsonResponse(
          { ok: true, reference, mode: "dispatched", slot, request },
          202
        );
      }
      const request = await createStoreRunRequest(slot, "pending");
      if (!request) return tableMissing(reference);
      return safeJsonResponse(
        {
          ok: true,
          reference,
          mode: "queued",
          slot,
          request,
          dispatchError: dispatch.error ?? "GITHUB_DISPATCH_FAILED",
        },
        202
      );
    }

    const request = await createStoreRunRequest(slot, "pending");
    if (!request) return tableMissing(reference);
    return safeJsonResponse({ ok: true, reference, mode: "queued", slot, request }, 202);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        {
          ok: false,
          code: "UNAUTHORIZED",
          message: "Faça login para pedir uma rodada do Bot Loja.",
          retryable: false,
          reference,
        },
        401
      );
    }
    console.warn(
      `[POST ${SCOPE}] pedido de rodada falhou:`,
      error instanceof Error ? error.message : "unknown"
    );
    return safeJsonResponse(
      {
        ok: false,
        code: "STORE_REQUEST_FAILED",
        message: "Não foi possível pedir a rodada do Bot Loja.",
        retryable: true,
        reference,
      },
      500
    );
  }
}

function tableMissing(reference: string) {
  return safeJsonResponse(
    {
      ok: false,
      code: "TABLE_MISSING",
      message: "Painel ainda não ativado: a migration 0048 precisa ser aplicada no Neon.",
      retryable: false,
      reference,
    },
    409
  );
}
