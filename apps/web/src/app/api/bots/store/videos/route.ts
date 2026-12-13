import { AuthError, requireUser } from "@/lib/auth/session";
import { listStoreVideos, requestStoreVideo } from "@/lib/bots/storeVideo";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/bots/store/videos — vídeos da fila de execução (F3).
 * Sem a migration 0050: `{ tableExists: false, videos: [] }`.
 */
export async function GET() {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const listing = await listStoreVideos();
    return safeJsonResponse({ ok: true, reference, ...listing }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para ver os vídeos.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/videos] leitura falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "READ_FAILED", message: "Não consegui ler os vídeos agora.", retryable: true, reference },
      500
    );
  }
}

/**
 * POST /api/bots/store/videos — pedir vídeo de um item aprovado com link.
 * Corpo: `{ runId, itemKey }`. O render acontece no passo de vídeo do
 * browser-worker (próxima execução do worker); aqui só entra na fila —
 * nunca finge que gerou.
 */
export async function POST(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const body = (await req.json().catch(() => null)) as {
      runId?: unknown;
      itemKey?: unknown;
    } | null;
    if (typeof body?.runId !== "string" || typeof body?.itemKey !== "string") {
      return safeJsonResponse(
        { ok: false, code: "INVALID_BODY", message: "Informe runId e itemKey.", retryable: false, reference },
        400
      );
    }
    const result = await requestStoreVideo(body.runId, body.itemKey);
    if (!result.ok) {
      const status = result.code === "TABLE_MISSING" ? 409 : result.code === "NOT_ELIGIBLE" ? 422 : 404;
      return safeJsonResponse(
        { ok: false, code: result.code, message: result.message, retryable: false, reference },
        status
      );
    }
    return safeJsonResponse(
      { ok: true, reference, video: result.video, alreadyExisted: result.alreadyExisted },
      202
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para pedir vídeo.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/videos] pedido falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "REQUEST_FAILED", message: "Não consegui registrar o pedido de vídeo.", retryable: true, reference },
      500
    );
  }
}
