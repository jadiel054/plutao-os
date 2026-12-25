/**
 * Runtime de conectores para o chat.
 * O modelo consulta: disponível no catálogo? conectado? capacidades/permissões?
 * Só tools de conectores CONNECTED são executáveis.
 */

import {
  listConnectorsForUser,
  getAccessToken,
  getConnectorRow,
} from "@/lib/connectors/service";
import { CONNECTOR_CATALOG, type ConnectorCapability, type ConnectorPublicView } from "@plutao/domain";
import { githubManifest } from "@/lib/connectors/manifests/github";
import { vercelManifest } from "@/lib/connectors/manifests/vercel";
import { supabaseManifest } from "@/lib/connectors/manifests/supabase";
import { telegramManifest } from "@/lib/connectors/manifests/telegram";
import { cloudflareManifest } from "@/lib/connectors/manifests/cloudflare";
import { renderManifest } from "@/lib/connectors/manifests/render";
import {
  detectAndExecuteGitHubTool,
  type GitHubToolExecutionResult,
} from "@/lib/chat/githubToolRunner";
import {
  detectAndExecuteVercelTool,
  type VercelToolExecutionResult,
} from "@/lib/chat/vercelToolRunner";
import {
  detectAndExecuteSupabaseTool,
  type SupabaseToolExecutionResult,
} from "@/lib/chat/supabaseToolRunner";
import {
  detectAndExecuteTelegramTool,
  type TelegramToolExecutionResult,
} from "@/lib/chat/telegramToolRunner";
import {
  detectAndExecuteCloudflareTool,
  type CloudflareToolExecutionResult,
} from "@/lib/chat/cloudflareToolRunner";
import {
  detectAndExecuteRenderTool,
  type RenderToolExecutionResult,
} from "@/lib/chat/renderToolRunner";
import {
  detectAndExecuteGenericTool,
  type GenericToolExecutionResult,
} from "@/lib/chat/genericToolRunner";
import {
  detectAndExecuteExportTool,
  type ExportToolExecutionResult,
} from "@/lib/chat/exportToolRunner";
import { detectAndExecuteBotsTool } from "@/lib/chat/botsToolRunner";
import { listCustomMcpServers } from "@/lib/mcp/customServers";
import type { CustomMcpServerRecord } from "@/lib/mcp/customServersView";
import { resolveMcpIntegrationState } from "@/lib/connectors/integrationState";

export type ConnectorRuntimeSnapshot = {
  connectors: ConnectorPublicView[];
  systemBlock: string;
  githubConnected: boolean;
  githubLogin: string | null;
  vercelConnected: boolean;
  vercelLogin: string | null;
  vercelToken: string | null;
  supabaseConnected: boolean;
  telegramConnected: boolean;
  cloudflareConnected: boolean;
  renderConnected: boolean;
};

export type ConnectorToolRunResult = {
  github: GitHubToolExecutionResult;
  vercel: VercelToolExecutionResult;
  supabase?: SupabaseToolExecutionResult;
  telegram?: TelegramToolExecutionResult;
  cloudflare?: CloudflareToolExecutionResult;
  render?: RenderToolExecutionResult;
  generic?: GenericToolExecutionResult;
  exportTool?: ExportToolExecutionResult;
  contextBlocks: string[];
  suggestedFollowUps: Array<{ id: string; label: string; prompt: string }>;
};

/** Merge persisted caps with manifest (so write actions appear even before reconnect). */
function enrichCapabilities(
  provider: string,
  status: string,
  stored: ConnectorCapability[]
): ConnectorCapability[] {
  if (status !== "connected") return stored;
  const manifest =
    provider === "github"
      ? githubManifest
      : provider === "vercel"
        ? vercelManifest
        : provider === "supabase"
          ? supabaseManifest
          : provider === "telegram"
            ? telegramManifest
            : provider === "cloudflare"
              ? cloudflareManifest
              : provider === "render"
                ? renderManifest
                : null;
  if (!manifest) return stored;
  const byName = new Map(stored.map((c) => [c.name, c]));
  for (const m of manifest.capabilities) {
    if (!byName.has(m.name)) {
      byName.set(m.name, {
        name: m.name,
        description: m.description,
        kind: "rest_api",
        mode: m.mode,
      });
    }
  }
  return Array.from(byName.values());
}

/**
 * MCP personalizado (ex.: Kiwify) entra no MESMO snapshot do chat:
 * timeline, prompt e /conectores leem uma verdade só. Antes o
 * snapshot só tinha o catálogo OAuth e a Kiwify conectada sumia da
 * timeline (bateria 2026-12-19). Estado via resolveMcpIntegrationState
 * — a mesma função da sala e de /conectores. Pura.
 */
export function mcpServerToConnectorView(server: CustomMcpServerRecord): ConnectorPublicView {
  const state = resolveMcpIntegrationState(server);
  const slug = server.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || server.id;
  return {
    id: `mcp-${server.id}`,
    provider: `mcp:${slug}` as ConnectorPublicView["provider"],
    displayName: server.name,
    status: state.connected ? "connected" : "disconnected",
    serverUrl: server.url,
    accountLogin: null,
    accountLabel: state.label,
    capabilities: (server.tools ?? []).map((tool) => ({
      name: tool.name,
      description: tool.description ?? undefined,
      kind: "mcp_tool" as const,
      mode: tool.readOnly ? ("read" as const) : ("write" as const),
    })),
    scopes: server.oauthScope ? server.oauthScope.split(/[ ,]+/).filter(Boolean) : [],
    lastError: server.lastError,
    connectedAt: state.connected ? server.lastTestedAt : null,
    tokenExpiresAt: server.oauthTokenExpiresAt,
    updatedAt: server.updatedAt,
  };
}

/**
 * Bloco de sistema dos conectores (prompt): só CONECTADO entra
 * detalhado (conta/capacidades executáveis). O catálogo desconectado
 * inteiro NÃO é injetado — só a contagem — e o modelo é instruído a
 * não recitar inventário sem o usuário perguntar. Pura (testável).
 */
export function buildConnectorSystemBlock(
  connectors: ConnectorPublicView[]
): string[] {
  const connected = connectors.filter((c) => c.status === "connected");
  const disconnectedCount =
    connectors.length -
    connected.length +
    CONNECTOR_CATALOG.filter(
      (entry) => !connectors.some((c) => c.provider === entry.provider)
    ).length;
  const lines: string[] = [
    "FERRAMENTAS NATIVAS DE EXPORTAÇÃO (sempre disponíveis; gravam em exports/ — caminho relativo à raiz do sandbox do usuário):",
    "- files.export_pdf: { filename, title, content } -> gera arquivo PDF real",
    "- files.export_xlsx: { filename, sheets: [{ name, rows }] } -> gera planilha Excel real",
    "- files.export_markdown: { filename, content, title, origin } -> gera arquivo Markdown com frontmatter",
    "- files.export_html: { filename, title, content } -> gera documento HTML autônomo estilizado",
    "",
    "CONECTORES CONECTADOS NESTA CONTA (fonte de verdade — não invente status):",
    "Só execute tools de conectores com status CONECTADO. Não recite este inventário nem liste conectores/ferramentas na resposta sem o usuário perguntar; mencione um conector só quando ele for relevante para o pedido.",
    "",
    "ESCRITAS E APROVAÇÃO HUMANA (Princípio 1):",
    "- Capabilities mode=write (ex.: repo_create, push_files, project_create, deploy_create) existem e são executáveis quando o conector está connected.",
    "- O runtime cria a confirmação de aprovação e o chat mostra o card Aprovar/Recusar. Essa é a única confirmação humana.",
    "- NÃO peça 'confirma no chat' / 'posso prosseguir?' para escritas. NÃO diga que só tem leitura se write estiver na lista.",
    "- NÃO ofereça guia manual ou CLI no lugar de usar a tool.",
    "- Intenção natural do usuário (ex.: criar site, criar repo, publicar no Vercel) deve mapear para as tools disponíveis nesta sessão.",
    "- Fluxo típico de site/app: GitHub (repo_create + push_files) → Vercel (project_create / deploy_create) com aprovação em cada escrita.",
  ];
  if (connected.length === 0) {
    lines.push("- Nenhum conector conectado nesta conta.");
  }
  for (const c of connected) {
    const caps =
      c.capabilities.length > 0
        ? c.capabilities
            .map(
              (cap) =>
                `${cap.name}[${cap.mode}]${cap.description ? ` (${cap.description})` : ""}`
            )
            .join("; ")
        : "(sem capabilities listadas)";
    const account = c.accountLogin ? `@${c.accountLogin}` : c.accountLabel || "—";
    lines.push(
      `- ${c.displayName} [${c.provider}]: status=connected; conta=${account}; capabilities=${caps}`
    );
  }
  if (disconnectedCount > 0) {
    lines.push(
      `- Outros ${disconnectedCount} conector(es) do catálogo estão desconectados (detalhe fora do contexto de propósito). Se o usuário pedir um deles pelo nome, oriente conectar na página Conectores (/conectores); sem pergunta, não liste nem recite o catálogo.`
    );
  }
  return lines;
}

export async function loadConnectorRuntime(
  userId: string
): Promise<ConnectorRuntimeSnapshot> {
  let connectors: ConnectorPublicView[] = [];
  try {
    connectors = await listConnectorsForUser(userId);
  } catch {
    connectors = CONNECTOR_CATALOG.map((c) => ({
      id: `catalog-${c.provider}`,
      provider: c.provider,
      displayName: c.displayName,
      status: "disconnected" as const,
      serverUrl: c.defaultServerUrl,
      accountLogin: null,
      accountLabel: null,
      capabilities: [],
      scopes: c.defaultScopes,
      lastError: null,
      connectedAt: null,
      tokenExpiresAt: null,
      updatedAt: new Date().toISOString(),
    }));
  }

  connectors = connectors.map((c) => ({
    ...c,
    capabilities: enrichCapabilities(c.provider, c.status, c.capabilities),
  }));

  // MCP personalizado na mesma verdade (Kiwify etc.): sem isto a
  // timeline/prompt negavam conector que /conectores mostra ligado.
  try {
    const { servers } = await listCustomMcpServers(userId);
    for (const server of servers) {
      const view = mcpServerToConnectorView(server);
      if (!connectors.some((c) => c.id === view.id)) connectors.push(view);
    }
  } catch {
    /* tabela MCP ausente: snapshot segue só com o catálogo */
  }

  let githubConnected = false;
  let githubLogin: string | null = null;
  let vercelConnected = false;
  let vercelLogin: string | null = null;
  let vercelToken: string | null = null;
  let supabaseConnected = false;
  let telegramConnected = false;
  let cloudflareConnected = false;
  let renderConnected = false;

  try {
    const ghTok = await getAccessToken(userId, "github");
    githubConnected = Boolean(ghTok);
    if (githubConnected) {
      const row = await getConnectorRow(userId, "github");
      githubLogin = row?.accountLogin ?? null;
    }
  } catch {
    /* migration pending */
  }

  try {
    const rndTok = await getAccessToken(userId, "render");
    renderConnected = Boolean(rndTok);
  } catch {
    /* migration pending */
  }

  try {
    const cfTok = await getAccessToken(userId, "cloudflare");
    cloudflareConnected = Boolean(cfTok);
  } catch {
    /* migration pending */
  }

  try {
    const tgTok = await getAccessToken(userId, "telegram");
    telegramConnected = Boolean(tgTok);
  } catch {
    /* migration pending */
  }

  try {
    const sbTok = await getAccessToken(userId, "supabase");
    supabaseConnected = Boolean(sbTok);
  } catch {
    /* migration pending */
  }

  try {
    vercelToken = await getAccessToken(userId, "vercel");
    vercelConnected = Boolean(vercelToken);
    if (vercelConnected) {
      const row = await getConnectorRow(userId, "vercel");
      vercelLogin = row?.accountLogin ?? null;
    }
  } catch {
    /* migration pending */
  }

  const lines = buildConnectorSystemBlock(connectors);

  return {
    connectors,
    systemBlock: lines.join("\n"),
    githubConnected,
    githubLogin,
    vercelConnected,
    vercelLogin,
    vercelToken,
    supabaseConnected,
    telegramConnected,
    cloudflareConnected,
    renderConnected,
  };
}

export async function runConnectedConnectorTools(opts: {
  userId: string;
  userText: string;
  missionId?: string | null;
  /** Conversa do turno: delegação a bot nasce ligada a ela (subagente visível no chat). */
  conversationId?: string | null;
  snapshot: ConnectorRuntimeSnapshot;
  /**
   * Allowlist de ferramentas (bots personalizados). null/undefined = sem
   * restrição (comportamento histórico do Nix). Um provedor fora da lista
   * simplesmente não executa — o runtime nunca "quase executa".
   */
  allowedTools?: readonly string[] | null;
}): Promise<ConnectorToolRunResult> {
  const { userId, userText, missionId, snapshot } = opts;
  const allowed = opts.allowedTools ?? null;
  const allows = (toolId: string) => allowed === null || allowed.includes(toolId);

  let github: GitHubToolExecutionResult = { executed: false };
  let vercel: VercelToolExecutionResult = { executed: false };
  let supabase: SupabaseToolExecutionResult = { executed: false };
  let telegram: TelegramToolExecutionResult = { executed: false };
  let cloudflare: CloudflareToolExecutionResult = { executed: false };
  let render: RenderToolExecutionResult = { executed: false };
  let generic: GenericToolExecutionResult = { executed: false };
  let exportTool: ExportToolExecutionResult = { executed: false };
  const contextBlocks: string[] = [];
  const suggestedFollowUps: Array<{ id: string; label: string; prompt: string }> = [];

  if (allows("exports")) exportTool = await detectAndExecuteExportTool({
    text: userText,
    userId,
    missionId: missionId ?? null,
  });
  if (exportTool.executed && exportTool.contextText) {
    contextBlocks.push(exportTool.contextText);
  }

  if (snapshot.githubConnected && allows("github")) {
    try {
      github = await detectAndExecuteGitHubTool({
        text: userText,
        userId,
        githubLogin: snapshot.githubLogin,
        missionId: missionId ?? null,
      });
      if ((github.executed || github.missingArgs) && github.contextText) {
        contextBlocks.push(github.contextText);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("[runConnectedConnectorTools github error]", err);
      github = {
        executed: false,
        contextText: `[ERRO NA FERRAMENTA GITHUB]\nNão consegui iniciar a operação GitHub: ${errMsg}\nInforme este erro de forma clara ao usuário.`,
      };
      if (github.contextText) contextBlocks.push(github.contextText);
    }
  }

  if (snapshot.vercelConnected && snapshot.vercelToken && allows("vercel")) {
    try {
      vercel = await detectAndExecuteVercelTool({
        text: userText,
        userText,
        userId,
        accessToken: snapshot.vercelToken,
        accountLogin: snapshot.vercelLogin,
        missionId: missionId ?? null,
      });
      if ((vercel.executed || vercel.missingArgs) && vercel.contextText) {
        contextBlocks.push(vercel.contextText);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("[runConnectedConnectorTools vercel error]", err);
      vercel = {
        executed: false,
        contextText: `[ERRO NA FERRAMENTA VERCEL]\nNão consegui iniciar a operação Vercel: ${errMsg}\nInforme este erro de forma clara ao usuário.`,
      };
      if (vercel.contextText) contextBlocks.push(vercel.contextText);
    }
  }

  if (snapshot.supabaseConnected && allows("supabase")) {
    try {
      supabase = await detectAndExecuteSupabaseTool({
        text: userText,
        userId,
        missionId: missionId ?? null,
      });
      if ((supabase.executed || supabase.missingArgs) && supabase.contextText) {
        contextBlocks.push(supabase.contextText);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("[runConnectedConnectorTools supabase error]", err);
      supabase = {
        executed: false,
        contextText: `[ERRO NA FERRAMENTA SUPABASE]\nNão consegui iniciar a operação Supabase: ${errMsg}\nInforme este erro de forma clara ao usuário.`,
      };
      if (supabase.contextText) contextBlocks.push(supabase.contextText);
    }
  }

  if (snapshot.telegramConnected && allows("telegram")) {
    try {
      telegram = await detectAndExecuteTelegramTool({
        text: userText,
        userId,
        missionId: missionId ?? null,
      });
      if ((telegram.executed || telegram.missingArgs) && telegram.contextText) {
        contextBlocks.push(telegram.contextText);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("[runConnectedConnectorTools telegram error]", err);
      telegram = {
        executed: false,
        contextText: `[ERRO NA FERRAMENTA TELEGRAM]\nNão consegui iniciar a operação Telegram: ${errMsg}\nInforme este erro de forma clara ao usuário.`,
      };
      if (telegram.contextText) contextBlocks.push(telegram.contextText);
    }
  }

  if (snapshot.cloudflareConnected && allows("cloudflare")) {
    try {
      cloudflare = await detectAndExecuteCloudflareTool({
        text: userText,
        userId,
        missionId: missionId ?? null,
      });
      if ((cloudflare.executed || cloudflare.missingArgs) && cloudflare.contextText) {
        contextBlocks.push(cloudflare.contextText);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("[runConnectedConnectorTools cloudflare error]", err);
      cloudflare = {
        executed: false,
        contextText: `[ERRO NA FERRAMENTA CLOUDFLARE]\nNão consegui iniciar a operação Cloudflare: ${errMsg}\nInforme este erro de forma clara ao usuário.`,
      };
      if (cloudflare.contextText) contextBlocks.push(cloudflare.contextText);
    }
  }

  if (snapshot.renderConnected && allows("render")) {
    try {
      render = await detectAndExecuteRenderTool({
        text: userText,
        userId,
        missionId: missionId ?? null,
      });
      if ((render.executed || render.missingArgs) && render.contextText) {
        contextBlocks.push(render.contextText);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error("[runConnectedConnectorTools render error]", err);
      render = {
        executed: false,
        contextText: `[ERRO NA FERRAMENTA RENDER]\nNão consegui iniciar a operação Render: ${errMsg}\nInforme este erro de forma clara ao usuário.`,
      };
      if (render.contextText) contextBlocks.push(render.contextText);
    }
  }

  // Rede interna (0037): Nix coordena bots no Chat; bots só com 'network'.
  if (allows("network")) {
    try {
      const bots = await detectAndExecuteBotsTool({
        text: userText,
        userId,
        missionId: missionId ?? null,
        conversationId: opts.conversationId ?? null,
      });
      if ((bots.executed || bots.missingArgs) && bots.contextText) {
        contextBlocks.push(bots.contextText);
      }
      if (bots.suggestedFollowUps) {
        suggestedFollowUps.push(...bots.suggestedFollowUps);
      }
    } catch (err) {
      console.error("[runConnectedConnectorTools bots error]", err);
      contextBlocks.push(
        "[ERRO NA REDE INTERNA DE BOTS]\nNão consegui executar a operação com bots. Informe o erro de forma clara ao usuário."
      );
    }
  }

  if (!github.executed && !vercel.executed && !supabase.executed && !telegram.executed && !cloudflare.executed && !render.executed) {
    generic = await detectAndExecuteGenericTool({
      text: userText,
      userId,
      missionId: missionId ?? null,
      allowedProviders: allowed,
    });
    if ((generic.executed || generic.missingArgs) && generic.contextText) {
      contextBlocks.push(generic.contextText);
    }
  }

  if (github.suggestedFollowUps) {
    suggestedFollowUps.push(...github.suggestedFollowUps);
  }
  if (vercel.suggestedFollowUps) {
    suggestedFollowUps.push(...vercel.suggestedFollowUps);
  }
  if (supabase.suggestedFollowUps) {
    suggestedFollowUps.push(...supabase.suggestedFollowUps);
  }
  if (telegram.suggestedFollowUps) {
    suggestedFollowUps.push(...telegram.suggestedFollowUps);
  }
  if (cloudflare.suggestedFollowUps) {
    suggestedFollowUps.push(...cloudflare.suggestedFollowUps);
  }
  if (render.suggestedFollowUps) {
    suggestedFollowUps.push(...render.suggestedFollowUps);
  }
  if (generic.suggestedFollowUps) {
    suggestedFollowUps.push(...generic.suggestedFollowUps);
  }

  return { github, vercel, supabase, telegram, cloudflare, render, generic, exportTool, contextBlocks, suggestedFollowUps };
}
