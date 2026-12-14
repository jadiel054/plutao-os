import { AuthError, requireUser } from "@/lib/auth/session";
import { startCustomMcpOAuth } from "@/lib/mcp/customServers";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Inicia o OAuth com a plataforma do servidor MCP: descoberta,
 * identidade do cliente (manual/CIMD/registro dinâmico), PKCE+state.
 * Devolve a URL de consentimento; a UI redireciona o navegador.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const reference = newRuntimeErrorReference();
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await startCustomMcpOAuth(user.id, id, {
      clientId: typeof body.clientId === "string" ? body.clientId : null,
      clientSecret: typeof body.clientSecret === "string" ? body.clientSecret : null,
    });
    if (!result.ok) {
      return safeJsonResponse(
        { ok: false, code: result.code, message: result.message, reference },
        result.code === "NOT_FOUND" ? 404 : 502
      );
    }
    return safeJsonResponse(
      { ok: true, reference, authorizationUrl: result.authorizationUrl },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login.", reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "MCP_OAUTH_START_FAILED", message: "Falha ao iniciar a autorização.", reference },
      500
    );
  }
}
