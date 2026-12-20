import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { listConnectorsForUser } from "@/lib/connectors/service";
import { isOAuthConfigured } from "@/lib/connectors/connectorOAuth";
import { canEncryptTokens } from "@/lib/connectors/crypto";
import { getAllConnectorManifests } from "@/lib/connectors/manifests";
import { sanitizeConnectorListing, type CapabilityStatusMap } from "@/lib/connectors/listing";
import {
  COMPUTER_VAULT_PLATFORMS,
  matchMcpServerForPlatform,
  resolveMcpIntegrationState,
} from "@/lib/connectors/integrationState";
import { listCustomMcpServers } from "@/lib/mcp/customServers";
import { evaluateCapability } from "@/lib/capabilities/registry";
import { sanitizeError } from "@/lib/security/sanitize";
import { CONNECTOR_CATALOG, getPlanDefinition } from "@plutao/domain";
import { getDb } from "@/lib/db";
import { users } from "@plutao/db";
import { eq } from "drizzle-orm";

export const runtime = "nodejs";

/**
 * GET /api/connectors — autenticado.
 *
 * Devolve catálogo + estado real do usuário. Cada conector passa por
 * `sanitizeConnectorListing` (allowlist de campos, erro sanitizado, estado
 * derivado connected/attention/expired/disconnected) e cada capability recebe
 * o status do registro (`enabled`), para a UI nunca prometer execução bloqueada.
 */
export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    const db = getDb();
    const userRows = await db
      .select({ plan: users.plan })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    const userPlanId = userRows[0]?.plan ?? "orbita_livre";
    const planDef = getPlanDefinition(userPlanId);

    const views = await listConnectorsForUser(user.id);
    const manifests = getAllConnectorManifests();

    const oauthConfigured: Record<string, boolean> = {};
    for (const m of manifests) {
      if (m.authMode === "oauth") {
        oauthConfigured[m.provider] = isOAuthConfigured(m.provider);
      }
    }

    const capabilityStatus: CapabilityStatusMap = {};
    for (const m of manifests) {
      for (const cap of m.capabilities) {
        const decision = evaluateCapability(m.provider, cap.name);
        capabilityStatus[`${m.provider}.${cap.name}`] = decision.allowed
          ? { enabled: true, reason: null }
          : { enabled: false, reason: decision.message };
      }
    }

    const connectors = sanitizeConnectorListing(views, {
      oauthConfiguredByProvider: oauthConfigured,
      capabilityStatus,
    });

    // Verdade única: servidores MCP personalizados entram no MESMO
    // payload que a sala do bot já consome (/api/connectors), com o
    // estado derivado por integrationState — /conectores e sala nunca
    // divergem (Kiwify MCP conectado não vira "sem conector" na sala).
    // Falha ao listar MCP não derruba o catálogo: lista vazia honesta.
    const mcp = await listCustomMcpServers(user.id).catch(() => ({
      tableExists: false,
      servers: [],
    }));
    const platformIntegrations = COMPUTER_VAULT_PLATFORMS.map((platform) => {
      const server = matchMcpServerForPlatform(mcp.servers, platform);
      if (!server) return { platformId: platform.id, source: "computer_vault" as const };
      const state = resolveMcpIntegrationState(server);
      return {
        platformId: platform.id,
        source: "mcp" as const,
        serverName: server.name,
        state: state.state,
        label: state.label,
        connected: state.connected,
        toolCount: state.toolCount,
      };
    });

    return NextResponse.json({
      connectors,
      mcpServers: mcp.servers,
      platformIntegrations,
      catalog: CONNECTOR_CATALOG,
      manifests,
      capabilityStatus,
      userPlan: {
        id: planDef.id,
        label: planDef.label,
        connectorsMax: planDef.connectorsMax,
      },
      oauth: {
        githubConfigured: oauthConfigured.github ?? false,
        vercelConfigured: oauthConfigured.vercel ?? false,
        providers: oauthConfigured,
        tokenEncryptionReady: canEncryptTokens(),
      },
      generatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.error("[connectors GET]", sanitizeError(e, "Falha ao listar conectores"));
    const msg = e instanceof Error ? e.message : "Falha ao listar conectores";
    if (msg.includes("connectors") || msg.includes("relation")) {
      return NextResponse.json(
        {
          error: "Tabela de conectores ainda não aplicada. Rode a migration 0004.",
          detail: sanitizeError(msg, "Detalhe indisponível"),
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: "Falha ao listar conectores" }, { status: 500 });
  }
}
