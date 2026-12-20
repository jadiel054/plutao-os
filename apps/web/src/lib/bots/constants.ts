/**
 * Bots personalizados — catálogo de ferramentas permitidas e limites.
 *
 * Bots são entidades independentes do agente principal (Nix): cada bot tem
 * instruções, ferramentas, conhecimento, modelo, memória e abertura próprios.
 * A allowlist abaixo é a ÚNICA fonte válida de `agents.tools` para kind="bot";
 * ids desconhecidos são recusados na validação (fail-closed).
 */

export const BOT_KIND = "bot" as const;
export const PRIMARY_AGENT_KIND = "primary" as const;
export const AGENT_KINDS = [PRIMARY_AGENT_KIND, BOT_KIND] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export const BOT_STATUSES = ["draft", "active", "archived"] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

export type BotToolRisk = "low" | "medium" | "high";

export type BotToolDefinition = {
  id: string;
  label: string;
  description: string;
  risk: BotToolRisk;
  /** Quando true, o bot depende de um conector OAuth configurado pelo usuário. */
  requiresConnector?: boolean;
};

/**
 * Ferramentas que um bot pode habilitar. "process" executa código no sandbox
 * e continua sujeito aos gates do runtime (flag + backend local), por isso é
 * marcado como risco alto e nunca vem habilitado por padrão.
 */
export const BOT_TOOL_CATALOG: readonly BotToolDefinition[] = [
  {
    id: "note",
    label: "Notas de trabalho",
    description: "Anotações estruturadas usadas pelo runtime durante a conversa.",
    risk: "low",
  },
  {
    id: "filesystem",
    label: "Arquivos do workspace",
    description:
      "Arquivos da área de trabalho durável do bot e do ambiente isolado da conversa.",
    risk: "medium",
  },
  {
    id: "process",
    label: "Terminal isolado",
    description: "Execução de comandos permitidos no ambiente isolado do bot.",
    risk: "high",
  },
  {
    id: "network",
    label: "Rede interna",
    description:
      "Comunicação interna real com Nix e outros bots autorizados, com limites anti-loop.",
    risk: "medium",
  },
  {
    id: "exports",
    label: "Exportação de arquivos",
    description: "Gera PDF, XLSX, Markdown ou HTML a partir do resultado.",
    risk: "low",
  },
  {
    id: "github",
    label: "GitHub",
    description: "Consulta e escrita em repositórios do conector GitHub (escrita pede sua confirmação antes de gravar).",
    risk: "medium",
    requiresConnector: true,
  },
  {
    id: "vercel",
    label: "Vercel",
    description: "Consulta e deploy em projetos Vercel conectados.",
    risk: "medium",
    requiresConnector: true,
  },
  {
    id: "supabase",
    label: "Supabase",
    description: "Consultas ao banco Supabase conectado.",
    risk: "medium",
    requiresConnector: true,
  },
  {
    id: "cloudflare",
    label: "Cloudflare",
    description: "Operações em recursos Cloudflare conectados.",
    risk: "medium",
    requiresConnector: true,
  },
  {
    id: "render",
    label: "Render",
    description: "Operações em serviços Render conectados.",
    risk: "medium",
    requiresConnector: true,
  },
  {
    id: "telegram",
    label: "Telegram",
    description: "Envio de mensagens pelo bot do Telegram conectado.",
    risk: "medium",
    requiresConnector: true,
  },
] as const;

export const BOT_TOOL_IDS: readonly string[] = BOT_TOOL_CATALOG.map((tool) => tool.id);

/** Ferramentas habilitadas por padrão em um bot novo (sem conector, sem terminal). */
export const DEFAULT_BOT_TOOLS: readonly string[] = ["note", "filesystem", "exports"];

export const BOT_LIMITS = {
  name: 60,
  description: 280,
  avatar: 8,
  instructions: 8000,
  welcomeMessage: 500,
  model: 120,
  knowledgeItems: 20,
  knowledgeTitle: 120,
  knowledgeContent: 4000,
  botsPerUser: 50,
  /** Teto do bloco de instruções + conhecimento injetado no system prompt. */
  chatContextChars: 6000,
} as const;

export const BOT_AVATAR_FALLBACK = "◆";

/** Rótulo humano de uma ferramenta; ids desconhecidos caem no próprio id. */
export function botToolLabel(id: string): string {
  return BOT_TOOL_CATALOG.find((tool) => tool.id === id)?.label ?? id;
}

/** Ids válidos (allowlist), na ordem do catálogo, sem duplicatas. */
export function normalizeBotToolIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim().toLowerCase();
    if (BOT_TOOL_IDS.includes(id)) seen.add(id);
  }
  return BOT_TOOL_IDS.filter((id) => seen.has(id));
}

/** Ids presentes em `raw` que NÃO pertencem à allowlist (para recusar input). */
export function unknownBotToolIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().toLowerCase())
    .filter((id) => id.length > 0 && !BOT_TOOL_IDS.includes(id));
}

export function isBotStatus(value: unknown): value is BotStatus {
  return typeof value === "string" && (BOT_STATUSES as readonly string[]).includes(value);
}

/** Rótulo humano do nível de autonomia do bot (nunca "standard" cru). */
export function botAutonomyLabel(level: string | null | undefined): string {
  switch ((level ?? "standard").toLowerCase()) {
    case "supervised":
      return "Autonomia supervisionada";
    case "autonomous":
      return "Autonomia ampla";
    case "standard":
    default:
      return "Autonomia padrão";
  }
}
