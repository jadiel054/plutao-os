import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { completeCustomMcpOAuth, testCustomMcpServer } from "@/lib/mcp/customServers";
import { getMcpIssuer } from "@/lib/mcp/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Retorno da plataforma após o consentimento OAuth. Valida state,
 * troca o código e volta para Conectores com o resultado na query
 * (sem token nenhum na URL).
 */
export async function GET(req: NextRequest) {
  const back = new URL("/conectores", getMcpIssuer());
  const user = await getSessionUser().catch(() => null);
  if (!user) {
    const login = new URL("/login", getMcpIssuer());
    login.searchParams.set("next", "/conectores");
    return NextResponse.redirect(login.toString());
  }
  const params = req.nextUrl.searchParams;
  try {
    const result = await completeCustomMcpOAuth(user.id, {
      code: params.get("code"),
      state: params.get("state"),
      error: params.get("error"),
      iss: params.get("iss"),
    });
    if (result.ok) {
      // Volta já testando: ferramentas listadas para o card
      // "Conectado ao Plutão" mostrar o servidor reconhecido.
      const tested = await testCustomMcpServer(user.id, result.serverId).catch(() => null);
      back.searchParams.set("mcp_oauth", "ok");
      back.searchParams.set("mcp_server", result.serverName);
      back.searchParams.set("mcp_server_id", result.serverId);
      back.searchParams.set("mcp_connected", tested?.ok ? "1" : "0");
      if (tested && !tested.ok) {
        back.searchParams.set(
          "mcp_message",
          `Autorizado, mas o teste falhou: ${tested.message}`.slice(0, 300)
        );
      }
    } else {
      back.searchParams.set("mcp_oauth", "erro");
      back.searchParams.set("mcp_message", result.message.slice(0, 300));
    }
  } catch {
    back.searchParams.set("mcp_oauth", "erro");
    back.searchParams.set("mcp_message", "Falha inesperada ao concluir a autorização.");
  }
  return NextResponse.redirect(back.toString());
}
