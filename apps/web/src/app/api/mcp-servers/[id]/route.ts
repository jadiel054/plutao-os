import { AuthError, requireUser } from "@/lib/auth/session";
import { deleteCustomMcpServer } from "@/lib/mcp/customServers";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Excluir servidor MCP registrado (a UI confirma antes, com detalhe). */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const reference = newRuntimeErrorReference();
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const result = await deleteCustomMcpServer(user.id, id);
    if (!result.ok) {
      return safeJsonResponse(
        { ok: false, code: "NOT_FOUND", message: result.message ?? "Servidor não encontrado.", reference },
        404
      );
    }
    return safeJsonResponse({ ok: true, reference }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login.", reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "MCP_SERVERS_FAILED", message: "Falha ao excluir servidor MCP.", reference },
      500
    );
  }
}
