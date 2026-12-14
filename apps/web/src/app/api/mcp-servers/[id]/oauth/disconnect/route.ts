import { AuthError, requireUser } from "@/lib/auth/session";
import { disconnectCustomMcpOAuth } from "@/lib/mcp/customServers";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Desconecta o OAuth: revoga na plataforma (best-effort) e limpa tokens. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const reference = newRuntimeErrorReference();
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const result = await disconnectCustomMcpOAuth(user.id, id);
    if (!result.ok) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: result.message ?? "Servidor não encontrado.", reference },
        404
      );
    }
    return safeJsonResponse({ ok: true, reference, revoked: result.revoked === true }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login.", reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "MCP_OAUTH_DISCONNECT_FAILED", message: "Falha ao desconectar.", reference },
      500
    );
  }
}
