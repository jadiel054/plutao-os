import { AuthError, requireUser } from "@/lib/auth/session";
import {
  listCustomMcpServers,
  registerAndConnectCustomMcpServer,
} from "@/lib/mcp/customServers";
import { validateCustomMcpServerInput } from "@/lib/mcp/customServersView";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Sondagem de endpoint + descoberta OAuth podem levar alguns segundos.
export const maxDuration = 60;

/**
 * Servidores MCP personalizados (fatia 6 + correção do fluxo):
 * GET lista (DTO sem segredo); POST registra com autocompletar —
 * aceita só o domínio, descobre o endpoint, testa na hora e, se a
 * plataforma pede OAuth, devolve `authorizationUrl` para a tela
 * redirecionar sozinha. Erro de validação carrega `field` para a
 * tela mostrar inline, nunca silêncio.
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
        {
          ok: false,
          code: "INVALID_INPUT",
          message: validated.message,
          field: validated.field,
          reference,
        },
        400
      );
    }
    const result = await registerAndConnectCustomMcpServer(user.id, validated.input);
    if (!result.ok) {
      return safeJsonResponse(
        {
          ok: false,
          code: result.code,
          message: result.message,
          field: result.field,
          reference,
        },
        result.code === "TABLE_MISSING" ? 503 : result.code === "ENDPOINT_NOT_FOUND" ? 422 : 409
      );
    }
    return safeJsonResponse(
      {
        ok: true,
        reference,
        outcome: result.outcome,
        server: result.server,
        completed: result.completed,
        message: result.message,
        authorizationUrl: result.authorizationUrl,
      },
      201
    );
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
