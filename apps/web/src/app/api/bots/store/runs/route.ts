import { AuthError, requireUser } from "@/lib/auth/session";
import {
  isStoreDispatchConfigured,
  listPendingStoreRunRequests,
  listStoreRuns,
} from "@/lib/bots/storeRunHistory";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCOPE = "api/bots/store/runs";

/**
 * GET /api/bots/store/runs — histórico das rodadas do Bot Loja para o
 * painel /bots/loja (migration 0048): rodadas recentes (top 5, roteiros,
 * status por produto), pedidos manuais pendentes e se o disparo imediato
 * está configurado.
 *
 * Somente leitura, só o usuário autenticado. Tabela ausente (migration
 * ainda não aplicada) NÃO é erro 500: vem no payload como
 * `tableExists: false` — o painel mostra "ainda não ativado". Toda saída
 * é JSON tipado (`code`/`message`/`retryable`/`reference`).
 */
export async function GET(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const limitParam = Number(new URL(req.url).searchParams.get("limit"));
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 50;
    const listing = await listStoreRuns(limit);
    const pendingRequests = listing.tableExists ? await listPendingStoreRunRequests() : [];
    return safeJsonResponse(
      {
        ok: true,
        scope: "user",
        userId: user.id,
        reference,
        store: {
          tableExists: listing.tableExists,
          readError: listing.readError,
          dispatchConfigured: isStoreDispatchConfigured(),
          runs: listing.runs,
          pendingRequests,
        },
      },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        {
          ok: false,
          code: "UNAUTHORIZED",
          message: "Faça login para ver as rodadas do Bot Loja.",
          retryable: false,
          reference,
        },
        401
      );
    }
    console.warn(
      `[GET ${SCOPE}] leitura das rodadas falhou:`,
      error instanceof Error ? error.message : "unknown"
    );
    return safeJsonResponse(
      {
        ok: false,
        code: "STORE_RUNS_UNAVAILABLE",
        message: "Não foi possível ler as rodadas do Bot Loja.",
        retryable: true,
        reference,
      },
      500
    );
  }
}
