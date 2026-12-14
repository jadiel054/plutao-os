import { AuthError, requireUser } from "@/lib/auth/session";
import {
  listCustomMcpServers,
  registerCustomMcpServer,
} from "@/lib/mcp/customServers";
import { validateCustomMcpServerInput } from "@/lib/mcp/customServersView";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Servidores MCP personalizados (fatia 6): registro real.
 * GET lista (DTO sem segredo); POST registra nome + URL https validada
 * contra SSRF + credencial opcional cifrada. Sem a tabela (migration
 * 0053), GET devolve `tableExists: false` e POST recusa sem salvar.
 */
export async function GET() {
  const reference = newRuntimeErrorReference();
  try {
    const user = await requireUser();
    const listing = await listCustomMcpServers(user.id);
    return safeJsonResponse({ ok: true, reference, ...listing }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para ver os servidores MCP.", reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "MCP_SERVERS_FAILED", message: "Falha ao listar servidores MCP.", reference },
      500
    );
  }
}

export async function POST(req: Request) {
  const reference = newRuntimeErrorReference();
  try {
    const user = await requireUser();
    const body = await req.json().catch(() => ({}));
    const validated = validateCustomMcpServerInput(body);
    if (!validated.ok) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_INPUT", message: validated.message, reference },
        400
      );
    }
    const result = await registerCustomMcpServer(user.id, validated.input);
    if (!result.ok) {
      return safeJsonResponse(
        { ok: false, code: result.code, message: result.message, reference },
        result.code === "TABLE_MISSING" ? 503 : 409
      );
    }
    return safeJsonResponse({ ok: true, reference, server: result.server }, 201);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para registrar servidor MCP.", reference },
        401
      );
    }
    return safeJsonResponse(
      { ok: false, code: "MCP_SERVERS_FAILED", message: "Falha ao registrar servidor MCP.", reference },
      500
    );
  }
}
