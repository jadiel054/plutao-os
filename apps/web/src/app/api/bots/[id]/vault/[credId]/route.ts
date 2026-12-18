import { AuthError, requireUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { deleteBotCredentialForBot } from "@/lib/bots/botVault";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE — excluir credencial do cofre do bot; perde o acesso na hora. */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string; credId: string }> }
) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id, credId } = await params;
    const bot = await loadOwnedBot(id, user.id);
    if (!bot) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: "Bot não encontrado.", retryable: false, reference },
        404
      );
    }
    const deleted = await deleteBotCredentialForBot(user.id, bot.id, credId);
    if (!deleted) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: "Credencial não encontrada no cofre.", retryable: false, reference },
        404
      );
    }
    return safeJsonResponse({ ok: true, reference, deleted: true }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para usar o cofre.", retryable: false, reference },
        401
      );
    }
    console.warn("[bots/vault] excluir falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "DELETE_FAILED", message: "Não consegui excluir agora.", retryable: true, reference },
      500
    );
  }
}
