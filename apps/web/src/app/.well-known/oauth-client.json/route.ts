import { getMcpIssuer } from "@/lib/mcp/tokens";
import {
  mcpOAuthCallbackUrl,
  mcpOAuthClientMetadataUrl,
} from "@/lib/mcp/customOAuth";

export const runtime = "nodejs";

/**
 * Client ID Metadata Document (CIMD) do Plutão como CLIENTE MCP.
 *
 * Plataformas que anunciam `client_id_metadata_document_supported`
 * aceitam esta URL como client_id — sem registro dinâmico e sem
 * allowlist manual. O callback é same-origin, como a especificação
 * pede. Cliente público: PKCE S256, sem segredo simétrico.
 */
export async function GET() {
  const appUrl = getMcpIssuer();
  return Response.json(
    {
      client_id: mcpOAuthClientMetadataUrl(appUrl),
      client_name: "Plutão OS",
      logo_uri: `${appUrl}/brand/icon-512.png`,
      redirect_uris: [mcpOAuthCallbackUrl(appUrl)],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    {
      headers: {
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
      },
    }
  );
}
