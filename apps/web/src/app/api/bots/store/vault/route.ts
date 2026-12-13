import { AuthError, requireUser } from "@/lib/auth/session";
import { listBotCredentials, saveBotCredential } from "@/lib/bots/botVault";
import { validateBotCredentialInput } from "@/lib/bots/botVaultView";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/bots/store/vault — credenciais do cofre do Bot Loja (F4).
 * DTO mascarado: o segredo NUNCA volta ao cliente depois de salvo.
 * Sem a migration 0051: `{ tableExists: false, credentials: [] }`.
 */
export async function GET() {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const listing = await listBotCredentials(user.id);
    return safeJsonResponse({ ok: true, reference, ...listing }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para ver o cofre.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/vault] leitura falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "READ_FAILED", message: "Não consegui ler o cofre agora.", retryable: true, reference },
      500
    );
  }
}

/**
 * POST /api/bots/store/vault — guardar credencial no cofre do bot.
 * Corpo: `{ site, label, username?, purpose, secret, igUserId? }`.
 * O segredo entra em claro só nesta chamada e é cifrado no servidor;
 * a resposta é o DTO mascarado. Salvar de novo a mesma finalidade
 * rotaciona a credencial (ex.: token do Meta renovado).
 */
export async function POST(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const body = await req.json().catch(() => null);
    const validation = validateBotCredentialInput(body);
    if (!validation.ok) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_BODY", message: validation.message, retryable: false, reference },
        400
      );
    }
    const result = await saveBotCredential(user.id, validation.input);
    if (!result.ok) {
      return safeJsonResponse(
        { ok: false, code: result.code, message: result.message, retryable: false, reference },
        409
      );
    }
    return safeJsonResponse(
      { ok: true, reference, credential: result.credential, rotated: result.rotated },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para usar o cofre.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/vault] salvar falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "SAVE_FAILED", message: "Não consegui salvar no cofre agora.", retryable: true, reference },
      500
    );
  }
}
