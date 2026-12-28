import type { BotRecord } from "./context";
import { botAllowsComputer, normalizeBotToolIds } from "./constants";
import {
  LIGHT_BOT_EXCLUDED,
  lightBotToolIds,
  type LightBotProfile,
} from "./lightBot";
import { buildBotFilesBlock, type BotFileContextEntry } from "./botFiles";
import { buildBotSkillsBlock, normalizeBotSkillSlugs, type EnabledBotSkill } from "./skills";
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
  computer: ["computer"],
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
  /** 0055 — arquivos do bot (texto extraído, dado não confiável rotulado). */
  files?: BotFileContextEntry[];
  /** 0055 — skills ligadas neste bot. */
  skills?: EnabledBotSkill[];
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

export function runtimeToolsForBot(
  botTools: unknown,
  opts: { light?: boolean } = {}
): ToolName[] {
  // Perfil leve serverless: interseção com a allowlist leve ANTES do
  // mapeamento — computador/processo/arquivos/conectores somem mesmo
  // ligados no perfil do bot, e nada é adicionado que ele não tinha.
  const ids = opts.light ? lightBotToolIds(botTools) : parseBotTools(botTools);
  const tools = new Set<ToolName>();
  for (const id of ids) {
    for (const tool of TOOL_MAP[id] ?? []) tools.add(tool);
  }
  if (!opts.light && botAllowsComputer(botTools)) tools.add("computer");
  return [...tools];
}

export type SerializedBotMemory = { content: string; kind: string };

export function serializeBotMissionContext(
  userContext: string | null,
  bot: Pick<BotRecord, "id" | "name" | "description" | "instructions" | "model" | "tools" | "knowledge" | "memoryEnabled">,
  opts: {
    memories?: readonly SerializedBotMemory[];
    files?: readonly BotFileContextEntry[];
    skills?: readonly EnabledBotSkill[];
  } = {}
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
    // Arquivos/skills entram já limitados pelos tetos de bloco na montagem
    // do prompt; aqui só saneamos forma e quantidade (fail-closed).
    files: (() => {
      // Teto cumulativo igual ao orçamento do bloco no prompt: a missão não
      // carrega texto que o prompt nunca usaria.
      let budget = 8_000;
      const out: BotFileContextEntry[] = [];
      for (const file of (opts.files ?? []).slice(0, 10)) {
        if (budget <= 0) break;
        if (typeof file?.extractedText !== "string" || !file.extractedText.trim()) continue;
        const text = file.extractedText.slice(0, budget);
        budget -= text.length;
        out.push({
          fileName: String(file.fileName ?? "arquivo").slice(0, 180),
          kind: String(file.kind ?? "text").slice(0, 20),
          extractedText: text,
          truncated: file.truncated === true || text.length < file.extractedText.length,
        });
      }
      return out;
    })(),
    skills: (opts.skills ?? [])
      .filter((skill) => normalizeBotSkillSlugs([skill?.slug]).length === 1)
      .slice(0, 6)
      .map((skill) => ({
        slug: skill.slug,
        name: String(skill.name ?? skill.slug).slice(0, 80),
        instructions: String(skill.instructions ?? "").slice(0, 4000),
      })),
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
    const files = Array.isArray(value.files)
      ? value.files
          .filter(
            (entry): entry is BotFileContextEntry =>
              !!entry &&
              typeof (entry as BotFileContextEntry).fileName === "string" &&
              typeof (entry as BotFileContextEntry).extractedText === "string"
          )
          .slice(0, 10)
      : [];
    const skills = Array.isArray(value.skills)
      ? value.skills
          .filter(
            (entry): entry is EnabledBotSkill =>
              !!entry &&
              typeof (entry as EnabledBotSkill).slug === "string" &&
              normalizeBotSkillSlugs([(entry as EnabledBotSkill).slug]).length === 1 &&
              typeof (entry as EnabledBotSkill).instructions === "string"
          )
          .slice(0, 6)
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
        files,
        skills,
      },
    };
  } catch {
    return { missionContext: raw.slice(0, markerAt).trim() || null, bot: null };
  }
}

export function buildDurableBotPrompt(
  bot: DurableBotProfile,
  opts: { lightProfile?: LightBotProfile | null } = {}
): string {
  const light = opts.lightProfile?.enabled ? opts.lightProfile : null;
  const tools = runtimeToolsForBot(bot.tools, { light: Boolean(light) });
  const blocks = [
    `IDENTIDADE DO BOT: Você é ${bot.name}, um trabalhador digital especializado independente da Nix. Não se apresente como Nix.`,
    bot.description ? `PROPÓSITO: ${bot.description}` : "",
    `INSTRUÇÕES DO BOT:\n${bot.instructions || "Siga o objetivo desta missão com precisão e comunique limitações honestamente."}`,
    `FERRAMENTAS AUTORIZADAS NESTA MISSÃO: ${tools.length ? tools.join(", ") : "nenhuma"}. A lista é um teto, não uma autorização adicional.`,
    light
      ? `PERFIL LEVE SERVERLESS ATIVO: sem ${LIGHT_BOT_EXCLUDED.join(", ")}. Teto de ${light.maxSteps} passos de modelo nesta execução — planeje para concluir dentro do teto e, se o objetivo exigir ferramenta fora do perfil, registre o bloqueio honestamente em vez de simular.`
      : "",
    bot.memoryEnabled ? "Use o contexto/evidências desta missão como memória operacional." : "Não use contexto ou histórico de outras missões; considere apenas esta missão e os dados nela fornecidos.",
    bot.memories?.length
      ? [
          `MEMÓRIA DURÁVEL (${bot.memories.length} entrada(s) ativas — fontes confirmadas/inferidas; trate inferências como hipóteses):`,
          ...bot.memories.map((memory, index) => `- [${memory.kind}] ${memory.content}`),
        ].join("\n")
      : "",
    buildBotSkillsBlock(bot.skills ?? []),
    buildBotFilesBlock(bot.files ?? []),
    ...bot.knowledge.map((item) => `BASE DE CONHECIMENTO — ${item.title}:\n${item.content}`),
  ];
  // Teto total maior que o histórico (16k) porque skills (≤6k) e arquivos
  // (≤8k) têm orçamentos próprios já aplicados nos blocos acima.
  return blocks.filter(Boolean).join("\n\n").slice(0, 30_000);
}
