import { AuthError, requireUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { listBotCredentialsForBot, saveBotCredentialForBot } from "@/lib/bots/botVault";
import { validateBotCredentialInput } from "@/lib/bots/botVaultView";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cofre de QUALQUER bot (F4 do teste de fogo) — mesmo formato do
 * cofre do Bot Loja, isolado por (usuário, bot). DTO mascarado: o
 * segredo NUNCA volta ao cliente depois de salvo. Bot de outro dono
 * (ou inexistente) = 404, sem revelar existência.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id } = await params;
    const bot = await loadOwnedBot(id, user.id);
    if (!bot) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: "Bot não encontrado.", retryable: false, reference },
        404
      );
    }
    const listing = await listBotCredentialsForBot(user.id, bot.id);
    return safeJsonResponse({ ok: true, reference, ...listing }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para ver o cofre.", retryable: false, reference },
        401
      );
    }
    console.warn("[bots/vault] leitura falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "READ_FAILED", message: "Não consegui ler o cofre agora.", retryable: true, reference },
      500
    );
  }
}

/**
 * POST — guardar credencial/login no cofre do bot. Corpo igual ao do
 * Bot Loja; para login de site: `{ purpose: "site_login", site,
 * label?, username, secret }` (secret = senha). Salvar o mesmo
 * site+conta rotaciona a senha sem duplicar.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id } = await params;
    const bot = await loadOwnedBot(id, user.id);
    if (!bot) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: "Bot não encontrado.", retryable: false, reference },
        404
      );
    }
    const body = await req.json().catch(() => null);
    const validation = validateBotCredentialInput(body);
    if (!validation.ok) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_BODY", message: validation.message, retryable: false, reference },
        400
      );
    }
    const result = await saveBotCredentialForBot(user.id, bot.id, validation.input);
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
    console.warn("[bots/vault] salvar falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "SAVE_FAILED", message: "Não consegui salvar no cofre agora.", retryable: true, reference },
      500
    );
  }
}
