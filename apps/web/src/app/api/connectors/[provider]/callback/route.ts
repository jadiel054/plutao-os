import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { completeOAuth, failOAuth } from "@/lib/connectors/service";
import {
  getAppBaseUrl,
  exchangeOAuthCode,
  fetchUserInfo,
  getDefaultCapabilities,
} from "@/lib/connectors/connectorOAuth";
import { getConnectorManifest } from "@/lib/connectors/manifests";
import { sanitizeError } from "@/lib/security/sanitize";
import type { ConnectorProviderId } from "@plutao/domain";
import { getDb } from "@/lib/db";
import { connectors } from "@plutao/db";
import { and, eq } from "drizzle-orm";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ provider: string }> | { provider: string } }
) {
  const resolvedParams = await context.params;
  const provider = resolvedParams.provider as ConnectorProviderId;
  const manifest = getConnectorManifest(provider);

  const baseUrl = getAppBaseUrl(req.url);
  // Volta para a experiência dedicada de Conectores, que exibe o resultado real.
  const redirectTarget = `${baseUrl}/conectores`;
  const redirectWith = (key: "connector_ok" | "connector_error", value: string) => {
    const url = new URL(redirectTarget);
    url.searchParams.set(key, value);
    return url.toString();
  };

  if (!manifest) {
    return NextResponse.redirect(
      redirectWith("connector_error", `Conector '${provider}' inválido`)
    );
  }

  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  let state = searchParams.get("state");
  const errParam = searchParams.get("error");
  const errDesc = searchParams.get("error_description");

  // Resolve usuário: 1) state no DB 2) sessão
  let userId: string | null = null;
  if (state) {
    const db = getDb();
    const rows = await db
      .select({ userId: connectors.userId })
      .from(connectors)
      .where(eq(connectors.oauthState, state))
      .limit(1);
    if (rows[0]) userId = rows[0].userId;
  }

  if (!userId) {
    const user = await getSessionUser();
    if (user) userId = user.id;
  }

  // Vercel Community /new às vezes não ecoa state. Se houver sessão e conector
  // em authorizing, reaproveita o oauthState gravado no beginOAuth.
  if (!state && userId && provider === "vercel") {
    const db = getDb();
    const rows = await db
      .select({ oauthState: connectors.oauthState })
      .from(connectors)
      .where(
        and(
          eq(connectors.userId, userId),
          eq(connectors.provider, provider),
          eq(connectors.status, "authorizing")
        )
      )
      .limit(1);
    if (rows[0]?.oauthState) {
      state = rows[0].oauthState;
    }
  }

  if (errParam || !code || !state) {
    const desc = sanitizeError(errDesc || errParam || "code_ou_state_ausente", "erro_desconhecido");
    if (userId) {
      await failOAuth(userId, provider, desc);
    }
    return NextResponse.redirect(
      redirectWith("connector_error", `Falha no OAuth de ${manifest.displayName}: ${desc}`)
    );
  }

  if (!userId) {
    return NextResponse.redirect(
      redirectWith("connector_error", "Sessão não encontrada para o callback OAuth")
    );
  }

  try {
    const redirectUri = `${baseUrl}/api/connectors/${provider}/callback`;
    const exchanged = await exchangeOAuthCode(provider, { code, redirectUri });

    if (!exchanged.ok) {
      await failOAuth(userId, provider, exchanged.error);
      return NextResponse.redirect(redirectWith("connector_error", exchanged.error));
    }

    const userResult = await fetchUserInfo(provider, exchanged.accessToken);
    if (!userResult.ok) {
      await failOAuth(userId, provider, userResult.error);
      return NextResponse.redirect(redirectWith("connector_error", userResult.error));
    }

    const capabilities = getDefaultCapabilities(provider);
    const expiresIn = exchanged.expiresIn ?? null;

    const result = await completeOAuth({
      userId,
      provider,
      state,
      accessToken: exchanged.accessToken,
      refreshToken: exchanged.refreshToken,
      expiresAt:
        typeof expiresIn === "number" && expiresIn > 0
          ? new Date(Date.now() + expiresIn * 1000)
          : null,
      accountLogin: userResult.login,
      accountLabel: userResult.name || userResult.login,
      scopes: manifest.defaultScopes ?? [],
      capabilities,
    });

    if ("error" in result) {
      const errMsg =
        result.error === "STATE_MISMATCH"
          ? "Sessão OAuth inválida ou expirada"
          : "Falha ao atualizar conector";
      await failOAuth(userId, provider, errMsg);
      return NextResponse.redirect(redirectWith("connector_error", errMsg));
    }

    return NextResponse.redirect(redirectWith("connector_ok", provider));
  } catch (e) {
    const msg = sanitizeError(e, "erro_desconhecido");
    await failOAuth(userId, provider, msg);
    return NextResponse.redirect(redirectWith("connector_error", msg));
  }
}
