import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getAccessToken } from "@/lib/connectors/service";
import { getConnectorManifest } from "@/lib/connectors/manifests";
import { verifyToken } from "@/lib/connectors/connectorOAuth";
import { connectorHonesty } from "@/lib/connectors/listing";
import { sanitizeError } from "@/lib/security/sanitize";
import type { ConnectorProviderId } from "@plutao/domain";

export const runtime = "nodejs";

/**
 * POST /api/connectors/[provider]/test — leitura segura que prova a conexão.
 * Usa a credencial cifrada só no servidor e a URL de verificação do
 * provedor; nenhum valor de token volta ao cliente. Conector casca/cofre
 * recusa com explicação, em vez de fingir teste.
 */
export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ provider: string }> | { provider: string } }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const { provider: rawProvider } = await context.params;
  const provider = rawProvider as ConnectorProviderId;
  const manifest = getConnectorManifest(provider);
  if (!manifest || manifest.runtimeOnly) {
    return NextResponse.json({ error: `Conector '${rawProvider}' inválido.` }, { status: 400 });
  }

  const honesty = connectorHonesty(provider);
  if (!honesty.testable) {
    return NextResponse.json(
      {
        ok: false,
        error: `${manifest.displayName}: ${honesty.detail}`,
        testedAt: new Date().toISOString(),
      },
      { status: 400 }
    );
  }

  const token = await getAccessToken(user.id, provider);
  if (!token) {
    return NextResponse.json(
      {
        ok: false,
        error: `${manifest.displayName} não está conectado (sem credencial ativa para testar).`,
        testedAt: new Date().toISOString(),
      },
      { status: 409 }
    );
  }

  try {
    const result = await verifyToken(provider, token);
    const testedAt = new Date().toISOString();
    if (!result.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: `O ${manifest.displayName} recusou a credencial salva: ${sanitizeError(result.error, "erro do provedor")}. Reconecte para renovar.`,
          testedAt,
        },
        { status: 502 }
      );
    }
    return NextResponse.json({
      ok: true,
      provider,
      accountLogin: result.login || null,
      testedAt,
    });
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        error: sanitizeError(e, `Falha de rede ao testar ${manifest.displayName}.`),
        testedAt: new Date().toISOString(),
      },
      { status: 502 }
    );
  }
}
