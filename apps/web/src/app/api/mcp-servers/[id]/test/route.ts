import { AuthError, requireUser } from "@/lib/auth/session";
import { testCustomMcpServer } from "@/lib/mcp/customServers";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Testar de verdade: conecta no servidor, lista as ferramentas reais e
 * grava estado/transporte/erro. Nada de sucesso inventado.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const reference = newRuntimeErrorReference();
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const result = await testCustomMcpServer(user.id, id);
    if (!result.ok) {
      return safeJsonResponse(
        {
          ok: false,
          code: result.code,
          message: result.message,
          server: result.server ?? null,
          reference,
        },
        result.code === "NOT_FOUND" ? 404 : 502
      );
    }
    return safeJsonResponse({ ok: true, reference, server: result.server }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login.", reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "MCP_TEST_FAILED", message: "Falha ao testar servidor MCP.", reference },
      500
    );
  }
}
