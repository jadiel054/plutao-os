import { AuthError, requireUser } from "@/lib/auth/session";
import { callCustomMcpTool } from "@/lib/mcp/customServers";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Chamar ferramenta do servidor registrado. Leitura anotada executa;
 * escrita cria Write Gate e devolve GATE_PENDING com o gateId — só
 * executa depois da aprovação humana no card (rota de gates chama o
 * serviço de volta com o payload persistido).
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const reference = newRuntimeErrorReference();
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const toolName = typeof body.toolName === "string" ? body.toolName.trim() : "";
    if (!toolName) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_INPUT", message: "Informe a ferramenta.", reference },
        400
      );
    }
    const args =
      body.args && typeof body.args === "object" && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};
    const result = await callCustomMcpTool({
      userId: user.id,
      serverId: id,
      toolName,
      args,
    });
    if (!result.ok) {
      return safeJsonResponse(
        {
          ok: false,
          code: result.code,
          message: result.message,
          gateId: result.gateId ?? null,
          reference,
        },
        result.code === "GATE_PENDING" ? 202 : result.code === "NOT_FOUND" ? 404 : 502
      );
    }
    return safeJsonResponse({ ok: true, reference, output: result.output }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login.", reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "MCP_CALL_FAILED", message: "Falha ao chamar ferramenta MCP.", reference },
      500
    );
  }
}
