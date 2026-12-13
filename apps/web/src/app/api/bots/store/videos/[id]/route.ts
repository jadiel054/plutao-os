import { AuthError, requireUser } from "@/lib/auth/session";
import { transitionStoreVideo } from "@/lib/bots/storeVideo";
import { STORE_VIDEO_STATES, type StoreVideoState } from "@/lib/bots/storeVideoView";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PATCH /api/bots/store/videos/[id] — aprovar/descartar vídeo gerado ou
 * pedir de novo após falha/descarte. Corpo: `{ state }`. Transição
 * inválida (ex.: aprovar o que ainda não gerou) → 409 tipado.
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const { id } = await context.params;
    const body = (await req.json().catch(() => null)) as { state?: unknown } | null;
    const state = STORE_VIDEO_STATES.find(
      (candidate): candidate is StoreVideoState => candidate === body?.state
    );
    if (!state) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_STATE", message: "Estado inválido.", retryable: false, reference },
        400
      );
    }
    const video = await transitionStoreVideo(id, state);
    if (!video) {
      return safeJsonResponse(
        {
          ok: false,
          code: "INVALID_TRANSITION",
          message: "Esse vídeo não pode ir para esse estado agora.",
          retryable: false,
          reference,
        },
        409
      );
    }
    return safeJsonResponse({ ok: true, reference, video }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para decidir o vídeo.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/videos] transição falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "TRANSITION_FAILED", message: "Não consegui atualizar o vídeo.", retryable: true, reference },
      500
    );
  }
}
