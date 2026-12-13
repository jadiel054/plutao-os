import { AuthError, requireUser } from "@/lib/auth/session";
import { deleteBotCredential } from "@/lib/bots/botVault";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DELETE /api/bots/store/vault/[id] — excluir credencial do cofre.
 * Exclusão definitiva do segredo cifrado; o bot perde o acesso na hora.
 */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id } = await params;
    const deleted = await deleteBotCredential(user.id, id);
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
    console.warn("[store/vault] excluir falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "DELETE_FAILED", message: "Não consegui excluir agora.", retryable: true, reference },
      500
    );
  }
}
