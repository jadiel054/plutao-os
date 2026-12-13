import { AuthError, requireUser } from "@/lib/auth/session";
import { publishStoreVideoToYoutube } from "@/lib/bots/storeYoutubePublish";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Download do MP4 público + upload resumable podem levar minutos.
export const maxDuration = 300;

/**
 * POST /api/bots/store/videos/[id]/publish-youtube — publicar o Short
 * aprovado no YouTube via API oficial (F5), dentro do mandato do bot
 * (teto diário, canal declarado, item aprovado com link) e do Write
 * Gate. Credencial OAuth só do cofre do bot. Corpo opcional:
 * `{ publishAt }` (ISO futuro) agenda a publicação. Recusas vêm com
 * código + motivo em pt-BR; sucesso registra evidência (video
 * id/permalink) e evento no feed.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id } = await params;
    const body = (await req.json().catch(() => null)) as { publishAt?: unknown } | null;
    const result = await publishStoreVideoToYoutube({
      userId: user.id,
      videoId: id,
      publishAt: typeof body?.publishAt === "string" ? body.publishAt : null,
    });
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
    console.warn("[store/videos/publish-youtube] falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "PUBLISH_FAILED", message: "Não consegui publicar agora. A fila segue normal.", retryable: true, reference },
      500
    );
  }
}
