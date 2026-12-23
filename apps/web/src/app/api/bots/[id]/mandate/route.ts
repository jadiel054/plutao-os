import { AuthError, requireUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import {
  getActiveMandateForBot,
  revokeAssistedLoginMandate,
  upsertAssistedLoginMandate,
} from "@/lib/bots/botMandate";
import { ASSISTED_LOGIN_CAPABILITY, type AssistedLoginGrant } from "@/lib/bots/botMandateView";
import { peekAllBotSiteLogins } from "@/lib/bots/botVault";
import { isAutomatedLoginForbiddenHost } from "@/lib/computer/loginDetect";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Mandato de login assistido por bot (PR-4).
 * GET: mandato atual (escopo origem+conta) do bot.
 * PUT { credentialIds }: concede reusar SOMENTE essas contas do cofre
 *   (origem/hash derivados no servidor; cliente não inventa escopo).
 *   Plataforma manual (Mercado Livre) nunca entra no mandato.
 * DELETE: revoga — a partir daí o card volta a perguntar.
 */
async function ownedBot(id: string, userId: string) {
  return loadOwnedBot(id, userId);
}

/** DTO sem hash da conta (escopo visível: origem + conta mascarada). */
function publicMandate(mandate: { assistedLogin?: { grants: AssistedLoginGrant[] } } | null) {
  if (!mandate) return null;
  return {
    ...mandate,
    assistedLogin: {
      grants: (mandate.assistedLogin?.grants ?? []).map(({ accountHash: _hash, ...grant }) => grant),
    },
  };
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id } = await params;
    const bot = await ownedBot(id, user.id);
    if (!bot) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: "Bot não encontrado.", retryable: false, reference },
        404
      );
    }
    const listing = await getActiveMandateForBot(user.id, bot.id, ASSISTED_LOGIN_CAPABILITY);
    return safeJsonResponse({ ok: true, reference, tableExists: listing.tableExists, mandate: publicMandate(listing.mandate) }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para ver o mandato.", retryable: false, reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "READ_FAILED", message: "Não consegui ler o mandato agora.", retryable: true, reference },
      500
    );
  }
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id } = await params;
    const bot = await ownedBot(id, user.id);
    if (!bot) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: "Bot não encontrado.", retryable: false, reference },
        404
      );
    }
    const body = (await req.json().catch(() => null)) as { credentialIds?: unknown } | null;
    const credentialIds = Array.isArray(body?.credentialIds)
      ? body.credentialIds.filter((v): v is string => typeof v === "string" && Boolean(v.trim()))
      : [];
    if (credentialIds.length === 0) {
      return safeJsonResponse(
        {
          ok: false,
          code: "EMPTY_SCOPE",
          message: "Escolha pelo menos uma conta guardada para o mandato — escopo vazio não autoriza nada. Para tirar o mandato, revogue.",
          retryable: false,
          reference,
        },
        400
      );
    }
    const peeks = await peekAllBotSiteLogins(user.id, bot.id);
    const grants: AssistedLoginGrant[] = [];
    for (const credentialId of credentialIds) {
      const peek = peeks.find((p) => p.id === credentialId);
      if (!peek || !peek.accountHash || peek.method !== "email_password") {
        return safeJsonResponse(
          {
            ok: false,
            code: "CREDENTIAL_NOT_ELIGIBLE",
            message: "Uma das contas escolhidas não é um login email/senha guardado deste bot — nada foi concedido.",
            retryable: false,
            reference,
          },
          400
        );
      }
      if (isAutomatedLoginForbiddenHost(peek.origin)) {
        return safeJsonResponse(
          {
            ok: false,
            code: "MANUAL_ONLY_PLATFORM",
            message: "Esta plataforma exige login manual e nunca entra em mandato de login automático — nada foi concedido.",
            retryable: false,
            reference,
          },
          400
        );
      }
      grants.push({
        origin: peek.origin,
        credentialId: peek.id,
        accountHash: peek.accountHash,
        usernameMasked: peek.usernameMasked,
        label: peek.label,
      });
    }
    const result = await upsertAssistedLoginMandate(user.id, bot.id, { grants });
    if (!result.ok) {
      return safeJsonResponse(
        { ok: false, code: result.code, message: result.message, retryable: false, reference },
        409
      );
    }
    return safeJsonResponse({ ok: true, reference, mandate: publicMandate(result.mandate) }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para conceder o mandato.", retryable: false, reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "SAVE_FAILED", message: "Não consegui salvar o mandato agora.", retryable: true, reference },
      500
    );
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id } = await params;
    const bot = await ownedBot(id, user.id);
    if (!bot) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: "Bot não encontrado.", retryable: false, reference },
        404
      );
    }
    const revoked = await revokeAssistedLoginMandate(user.id, bot.id);
    return safeJsonResponse({ ok: true, reference, revoked }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para revogar o mandato.", retryable: false, reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "DELETE_FAILED", message: "Não consegui revogar agora.", retryable: true, reference },
      500
    );
  }
}
