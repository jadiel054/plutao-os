import { AuthError, requireUser } from "@/lib/auth/session";
import { publishStoreVideoToInstagram } from "@/lib/bots/storeInstagramPublish";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Container do Instagram pode levar minutos processando; o serviço faz
// poll com teto próprio e devolve `publishing` retomável se passar.
export const maxDuration = 300;

/**
 * POST /api/bots/store/videos/[id]/publish — publicar o Reel aprovado
 * no Instagram via API oficial (F4), dentro do mandato do bot (teto
 * diário, conta declarada, item aprovado com link) e do Write Gate.
 * Token só do cofre do bot. Recusas vêm com código + motivo em pt-BR;
 * sucesso registra evidência (media id/permalink) e evento no feed.
 */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id } = await params;
    const result = await publishStoreVideoToInstagram({ userId: user.id, videoId: id });
    if (!result.ok) {
      const status =
        result.code === "VIDEO_NOT_FOUND"
          ? 404
          : result.code === "GATE_PENDING"
            ? 202
            : result.code === "PUBLISH_FAILED"
              ? 502
              : 422;
      return safeJsonResponse(
        { ok: false, code: result.code, message: result.message, retryable: false, reference },
        status
      );
    }
    return safeJsonResponse(
      {
        ok: true,
        reference,
        state: result.state,
        publication: result.publication,
        message: result.message,
      },
      result.state === "publishing" ? 202 : 200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para publicar.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/videos/publish] falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "PUBLISH_FAILED", message: "Não consegui publicar agora. A fila segue normal.", retryable: true, reference },
      500
    );
  }
}
