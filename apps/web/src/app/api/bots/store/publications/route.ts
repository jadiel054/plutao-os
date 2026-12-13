import { AuthError, requireUser } from "@/lib/auth/session";
import { listStorePublications } from "@/lib/bots/storeInstagramPublish";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/bots/store/publications — evidência das publicações (F4):
 * estado, media id, permalink e horário por vídeo/canal. Sem a
 * migration 0051: `{ tableExists: false, publications: [] }`.
 */
export async function GET() {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const listing = await listStorePublications();
    return safeJsonResponse({ ok: true, reference, ...listing }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para ver as publicações.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/publications] leitura falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "READ_FAILED", message: "Não consegui ler as publicações agora.", retryable: true, reference },
      500
    );
  }
}
