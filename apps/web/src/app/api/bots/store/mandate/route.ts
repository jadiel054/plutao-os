import { AuthError, requireUser } from "@/lib/auth/session";
import { hasBotCredential } from "@/lib/bots/botVault";
import {
  getActiveBotMandate,
  revokeInstagramMandate,
  upsertInstagramMandate,
} from "@/lib/bots/botMandate";
import { parseInstagramPublishConstraints } from "@/lib/bots/botMandateView";
import { countInstagramPublicationsToday } from "@/lib/bots/storeInstagramPublish";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/bots/store/mandate — mandato de publicação do Bot Loja (F4)
 * + prontidão (token no cofre? publicações de hoje?). Sem a migration
 * 0051: `{ tableExists: false, mandate: null, ... }`.
 */
export async function GET() {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const listing = await getActiveBotMandate(user.id);
    const [publishedToday, hasInstagramCredential] = await Promise.all([
      countInstagramPublicationsToday(),
      hasBotCredential(user.id, "instagram_publish"),
    ]);
    return safeJsonResponse(
      { ok: true, reference, ...listing, publishedToday, hasInstagramCredential },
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
 * publicação. Corpo: `{ maxPerDay, declaredAccount, accountUsername }`.
 * A declaração é a palavra do Jadiel de que a conta foi declarada no
 * cadastro de afiliado do ML; sem ela marcada, nada publica.
 */
export async function PUT(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const body = await req.json().catch(() => null);
    const constraints = parseInstagramPublishConstraints(body);
    const result = await upsertInstagramMandate(user.id, constraints);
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
 * DELETE /api/bots/store/mandate — revogar o mandato de publicação.
 * A partir da revogação, nenhuma publicação acontece por mandato.
 */
export async function DELETE() {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const revoked = await revokeInstagramMandate(user.id);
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
