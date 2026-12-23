import { AuthError, requireUser } from "@/lib/auth/session";
import { hasBotCredential } from "@/lib/bots/botVault";
import {
  getActiveBotMandate,
  revokeInstagramMandate,
  revokeYoutubeMandate,
  upsertInstagramMandate,
  upsertYoutubeMandate,
} from "@/lib/bots/botMandate";
import {
  parseInstagramPublishConstraints,
  YOUTUBE_PUBLISH_CAPABILITY,
  type PublishChannel,
} from "@/lib/bots/botMandateView";
import { countInstagramPublicationsToday } from "@/lib/bots/storeInstagramPublish";
import { countYoutubePublicationsToday } from "@/lib/bots/storeYoutubePublish";

function parseChannel(value: unknown): PublishChannel | null {
  if (value === undefined || value === null || value === "instagram") return "instagram";
  if (value === "youtube") return "youtube";
  return null;
}
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/bots/store/mandate — mandatos de publicação do Bot Loja
 * (Instagram F4 + YouTube F5) + prontidão (credencial no cofre?
 * publicações de hoje?). Sem a migration 0051:
 * `{ tableExists: false, mandate: null, youtubeMandate: null, ... }`.
 */
export async function GET() {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const listing = await getActiveBotMandate(user.id);
    const youtubeListing = await getActiveBotMandate(user.id, YOUTUBE_PUBLISH_CAPABILITY);
    const [
      publishedToday,
      hasInstagramCredential,
      youtubePublishedToday,
      hasYoutubeCredential,
    ] = await Promise.all([
      countInstagramPublicationsToday(),
      hasBotCredential(user.id, "instagram_publish"),
      countYoutubePublicationsToday(),
      hasBotCredential(user.id, "youtube_publish"),
    ]);
    return safeJsonResponse(
      {
        ok: true,
        reference,
        ...listing,
        publishedToday,
        hasInstagramCredential,
        youtubeMandate: youtubeListing.mandate,
        youtubePublishedToday,
        hasYoutubeCredential,
      },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para ver o mandato.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/mandate] leitura falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "READ_FAILED", message: "Não consegui ler o mandato agora.", retryable: true, reference },
      500
    );
  }
}

/**
 * PUT /api/bots/store/mandate — conceder/atualizar o mandato de
 * publicação. Corpo: `{ channel?, maxPerDay, declaredAccount,
 * accountUsername }` (channel padrão "instagram"; "youtube" na F5).
 * A declaração é a palavra do Jadiel de que a conta/canal foi declarado
 * no cadastro de afiliado do ML; sem ela marcada, nada publica.
 */
export async function PUT(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const body = (await req.json().catch(() => null)) as { channel?: unknown } | null;
    const channel = parseChannel(body?.channel);
    if (!channel) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_CHANNEL", message: "Canal de mandato inválido.", retryable: false, reference },
        400
      );
    }
    const constraints = parseInstagramPublishConstraints(body);
    const result =
      channel === "youtube"
        ? await upsertYoutubeMandate(user.id, constraints)
        : await upsertInstagramMandate(user.id, constraints);
    if (!result.ok) {
      return safeJsonResponse(
        { ok: false, code: result.code, message: result.message, retryable: false, reference },
        409
      );
    }
    return safeJsonResponse({ ok: true, reference, mandate: result.mandate }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para conceder mandato.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/mandate] salvar falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "SAVE_FAILED", message: "Não consegui salvar o mandato agora.", retryable: true, reference },
      500
    );
  }
}

/**
 * DELETE /api/bots/store/mandate?channel=youtube — revogar o mandato
 * de publicação do canal (padrão Instagram). A partir da revogação,
 * nenhuma publicação daquele canal acontece por mandato.
 */
export async function DELETE(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const channel = parseChannel(new URL(req.url).searchParams.get("channel"));
    if (!channel) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_CHANNEL", message: "Canal de mandato inválido.", retryable: false, reference },
        400
      );
    }
    const revoked =
      channel === "youtube"
        ? await revokeYoutubeMandate(user.id)
        : await revokeInstagramMandate(user.id);
    return safeJsonResponse({ ok: true, reference, revoked }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para revogar o mandato.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/mandate] revogar falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "DELETE_FAILED", message: "Não consegui revogar agora.", retryable: true, reference },
      500
    );
  }
}
