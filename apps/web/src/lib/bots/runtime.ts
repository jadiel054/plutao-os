import type { BotRecord } from "./context";
import { normalizeBotToolIds } from "./constants";
import type { ToolName } from "@/lib/runtime/tools/types";

const OPEN = "\n<plutao-bot-runtime:v1>";
const CLOSE = "</plutao-bot-runtime>";
const TOOL_MAP: Record<string, ToolName[]> = {
  note: ["note"],
  filesystem: [
    "filesystem",
    "bots.workspace.list",
    "bots.workspace.read",
    "bots.workspace.write",
  ],
  process: ["process"],
  network: [
    "bots.search",
    "bots.status",
    "bots.message",
    "bots.delegate",
    "bots.overview",
    "bots.children",
    "bots.remember",
  ],
  exports: ["files.export_pdf", "files.export_xlsx", "files.export_markdown", "files.export_html"],
  github: ["github"],
  vercel: ["vercel"],
  supabase: ["supabase"],
  telegram: ["telegram"],
  cloudflare: ["cloudflare"],
  render: ["render"],
};

export type DurableBotProfile = {
  botId: string;
  name: string;
  description: string | null;
  instructions: string;
  model: string | null;
  tools: string[];
  knowledge: Array<{ title: string; content: string }>;
  memoryEnabled: boolean;
  /** 0037 — memória durável ativa (recall limitado), injetada no contexto. */
  memories?: Array<{ content: string; kind: string }>;
};

export type DurableBotContext = { missionContext: string | null; bot: DurableBotProfile | null };

function parseBotTools(raw: unknown): string[] {
  return normalizeBotToolIds(raw);
}

function parseKnowledge(raw: unknown): Array<{ title: string; content: string }> {
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is { title: string; content: string } =>
    !!entry && typeof entry === "object" &&
    typeof (entry as { title?: unknown }).title === "string" &&
    typeof (entry as { content?: unknown }).content === "string"
  );
}

export function runtimeToolsForBot(botTools: unknown): ToolName[] {
  const tools = new Set<ToolName>();
  for (const id of parseBotTools(botTools)) {
    for (const tool of TOOL_MAP[id] ?? []) tools.add(tool);
  }
  return [...tools];
}

export type SerializedBotMemory = { content: string; kind: string };

export function serializeBotMissionContext(
  userContext: string | null,
  bot: Pick<BotRecord, "id" | "name" | "description" | "instructions" | "model" | "tools" | "knowledge" | "memoryEnabled">,
  opts: { memories?: readonly SerializedBotMemory[] } = {}
): string {
  let knowledgeBudget = 6000;
  const knowledge: DurableBotProfile["knowledge"] = [];
  for (const entry of parseKnowledge(bot.knowledge).slice(0, 20)) {
    if (knowledgeBudget <= 0) break;
    const title = entry.title.slice(0, 120);
    const content = entry.content.slice(0, Math.max(0, knowledgeBudget - title.length));
    if (!content) continue;
    knowledge.push({ title, content });
    knowledgeBudget -= title.length + content.length;
  }
  const profile: DurableBotProfile = {
    botId: bot.id,
    name: bot.name.slice(0, 60),
    description: bot.description?.slice(0, 280) ?? null,
    instructions: (bot.instructions ?? "").slice(0, 8000),
    model: bot.model?.slice(0, 120) ?? null,
    tools: parseBotTools(bot.tools),
    knowledge,
    memoryEnabled: bot.memoryEnabled,
    // Memória durável só entra com memoryEnabled ativo e dentro do orçamento
    // já aplicado pelo recall (recallBotMemories).
    memories:
      bot.memoryEnabled && opts.memories?.length
        ? opts.memories.slice(0, 40).map((memory) => ({
            content: memory.content.slice(0, 2000),
            kind: memory.kind === "inferred" ? "inferred" : "confirmed",
          }))
        : [],
  };
  const human = userContext?.trim() ?? "";
  return `${human}${OPEN}${JSON.stringify(profile)}${CLOSE}`;
}

export function parseBotMissionContext(raw: unknown): DurableBotContext {
  if (typeof raw !== "string") return { missionContext: null, bot: null };
  const markerAt = raw.lastIndexOf(OPEN);
  if (markerAt < 0) return { missionContext: raw.trim() || null, bot: null };
  const endAt = raw.indexOf(CLOSE, markerAt + OPEN.length);
  if (endAt < 0) return { missionContext: raw.trim() || null, bot: null };
  try {
    const value = JSON.parse(raw.slice(markerAt + OPEN.length, endAt)) as Partial<DurableBotProfile>;
    if (value.botId == null || typeof value.botId !== "string" || typeof value.name !== "string") {
      return { missionContext: raw.slice(0, markerAt).trim() || null, bot: null };
    }
    const tools = parseBotTools(value.tools);
    const knowledge = Array.isArray(value.knowledge)
      ? value.knowledge.filter((entry): entry is { title: string; content: string } =>
          !!entry && typeof entry.title === "string" && typeof entry.content === "string"
        ).slice(0, 20)
      : [];
    const memories = Array.isArray(value.memories)
      ? value.memories
          .filter(
            (entry): entry is { content: string; kind: string } =>
              !!entry && typeof entry.content === "string" && typeof entry.kind === "string"
          )
          .slice(0, 40)
      : [];
    return {
      missionContext: raw.slice(0, markerAt).trim() || null,
      bot: {
        botId: value.botId,
        name: value.name.slice(0, 60),
        description: typeof value.description === "string" ? value.description.slice(0, 280) : null,
        instructions: typeof value.instructions === "string" ? value.instructions.slice(0, 8000) : "",
        model: typeof value.model === "string" ? value.model.slice(0, 120) : null,
        tools,
        knowledge,
        memoryEnabled: value.memoryEnabled !== false,
        memories,
      },
    };
  } catch {
    return { missionContext: raw.slice(0, markerAt).trim() || null, bot: null };
  }
}

export function buildDurableBotPrompt(bot: DurableBotProfile): string {
  const tools = runtimeToolsForBot(bot.tools);
  const blocks = [
    `IDENTIDADE DO BOT: Você é ${bot.name}, um trabalhador digital especializado independente da Nix. Não se apresente como Nix.`,
    bot.description ? `PROPÓSITO: ${bot.description}` : "",
    `INSTRUÇÕES DO BOT:\n${bot.instructions || "Siga o objetivo desta missão com precisão e comunique limitações honestamente."}`,
    `FERRAMENTAS AUTORIZADAS NESTA MISSÃO: ${tools.length ? tools.join(", ") : "nenhuma"}. A lista é um teto, não uma autorização adicional.`,
    bot.memoryEnabled ? "Use o contexto/evidências desta missão como memória operacional." : "Não use contexto ou histórico de outras missões; considere apenas esta missão e os dados nela fornecidos.",
    bot.memories?.length
      ? [
          `MEMÓRIA DURÁVEL (${bot.memories.length} entrada(s) ativas — fontes confirmadas/inferidas; trate inferências como hipóteses):`,
          ...bot.memories.map((memory, index) => `- [${memory.kind}] ${memory.content}`),
        ].join("\n")
      : "",
    ...bot.knowledge.map((item) => `BASE DE CONHECIMENTO — ${item.title}:\n${item.content}`),
  ];
  return blocks.filter(Boolean).join("\n\n").slice(0, 16_000);
}
