/**
 * Manifesto versionado de capacidades — gerado do código, lido em runtime.
 *
 * Pedido do Jadiel (2026-12-15): a cada atualização do sistema, mesmo um
 * botão ou uma letra, o agente identifica a novidade e atualiza a memória
 * dele sempre — não uma vez, nem agendado.
 *
 * Como funciona:
 * - O manifesto é DERIVADO das fontes reais do código (navegação/telas,
 *   catálogo de avatares, registro de capacidades de conectores, tools
 *   internas e níveis de esforço). Nada é escrito à mão aqui: mudou a
 *   fonte, mudou o manifesto e a versão (hash do conteúdo).
 * - A cada conversa, o runtime compara a versão atual com a última que o
 *   agente "viu" para aquele usuário (guardada nas preferências dele).
 *   Diferiu → as novidades entram no contexto daquela resposta e a
 *   memória é atualizada na hora. Igual → nada é injetado.
 * - Limite honesto: o manifesto cobre o que tem fonte declarativa no
 *   código. Um botão novo sem entrada em nenhuma fonte (nav, registro,
 *   catálogo) não aparece — por isso a regra do projeto é declarar
 *   capacidade nova na fonte, não só desenhar na tela.
 */
import {
  AGENT_TOOL_REGISTRY,
  listChatExecutableAgentTools,
  resolveHonestToolState,
} from "@plutao/domain";
import { detectToolEnvironment } from "@/lib/agent/tools/environment";
import { SEARCHABLE_PAGES } from "@/lib/navigation/navModel";
import { PERSONA_AVATARS, PERSONA_AVATAR_IDS } from "@/lib/preferences/personalization";
import { getEnabledCapabilities, INTERNAL_TOOL_CONTROLS } from "@/lib/capabilities/registry";
import { EFFORT_CONFIG, EFFORT_LEVELS } from "@/lib/chat/effort";
import { CHAT_CLOUD_MODELS } from "@/lib/chat/modelOptions";

export type CapabilityManifestEntry = {
  /** Id estável com prefixo de categoria: tela:/avatar:/capacidade:/tool:/esforco: */
  id: string;
  label: string;
  detail?: string;
};

export type CapabilityManifest = {
  /** Hash do conteúdo — muda quando qualquer entrada muda. */
  version: string;
  entries: CapabilityManifestEntry[];
};

/** Hash FNV-1a determinístico (sem dependência, igual em todo runtime). */
export function manifestHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function buildEntries(): CapabilityManifestEntry[] {
  const entries: CapabilityManifestEntry[] = [];

  for (const page of SEARCHABLE_PAGES) {
    entries.push({
      id: `tela:${page.href}`,
      label: page.label,
      detail: page.description ?? page.href,
    });
  }
  for (const id of PERSONA_AVATAR_IDS) {
    const avatar = PERSONA_AVATARS[id];
    entries.push({
      id: `avatar:${id}`,
      label: avatar.label,
      detail: `${avatar.description} (${avatar.category})`,
    });
  }
  for (const capability of getEnabledCapabilities()) {
    entries.push({
      id: `capacidade:${capability.id}`,
      label: capability.id,
      detail: capability.mode === "read" ? "leitura" : "escrita com gate",
    });
  }
  for (const tool of Object.keys(INTERNAL_TOOL_CONTROLS)) {
    entries.push({ id: `tool:${tool}`, label: tool, detail: "ferramenta interna" });
  }
  // Registro declarativo de ferramentas (estudo 2026-12-15): ferramenta
  // nova registrada aparece sozinha aqui, com o estado real — ligada
  // executa; sem executor, o agente declara em vez de simular.
  const toolEnvironment = detectToolEnvironment();
  for (const tool of AGENT_TOOL_REGISTRY) {
    const honest = resolveHonestToolState(tool, toolEnvironment);
    entries.push({
      id: `ferramenta:${tool.name}`,
      label: tool.name,
      detail:
        `${tool.description} · estado: ${tool.state}` +
        (tool.environment
          ? ` · ambiente ${tool.environment}: ${toolEnvironment[tool.environment] ? "presente" : "ausente"}`
          : "") +
        ` · capacidade: ${honest.state} (${honest.reason})`,
    });
  }
  for (const level of EFFORT_LEVELS) {
    entries.push({
      id: `esforco:${level}`,
      label: `Esforço ${EFFORT_CONFIG[level].label}`,
      detail: EFFORT_CONFIG[level].description,
    });
  }
  for (const model of CHAT_CLOUD_MODELS) {
    entries.push({
      id: `modelo:${model.id}`,
      label: model.name,
      detail: `${model.providerName} · selecionável no compositor do chat; disponibilidade real depende da chave no servidor e do plano`,
    });
  }
  // Ordenação estável: a versão só muda quando o conteúdo muda.
  return entries.sort((a, b) => a.id.localeCompare(b.id));
}

let cached: CapabilityManifest | null = null;

/** Manifesto atual, gerado das fontes do código deste deploy. */
export function getCapabilityManifest(): CapabilityManifest {
  if (cached) return cached;
  const entries = buildEntries();
  const canonical = entries
    .map((e) => `${e.id}|${e.label}|${e.detail ?? ""}`)
    .join("\n");
  cached = { version: manifestHash(canonical), entries };
  return cached;
}

/** Só para testes que mexem nas fontes. */
export function __resetCapabilityManifestCache(): void {
  cached = null;
}

export type ManifestSeen = {
  version: string;
  ids: string[];
};

/** Lê o registro "última versão vista" das preferências (tolerante). */
export function readManifestSeen(raw: unknown): ManifestSeen | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const seen = raw as Record<string, unknown>;
  if (typeof seen.version !== "string" || !seen.version) return null;
  const ids = Array.isArray(seen.ids)
    ? seen.ids.filter((id): id is string => typeof id === "string")
    : [];
  return { version: seen.version, ids };
}

export type ManifestDiff = {
  changed: boolean;
  /** Entradas que não existiam na versão vista. */
  added: CapabilityManifestEntry[];
  /** Ids que existiam e sumiram. */
  removedIds: string[];
  /** Primeira vez: sem base de comparação, não é "novidade". */
  firstSeen: boolean;
};

export function diffManifest(
  manifest: CapabilityManifest,
  seen: ManifestSeen | null
): ManifestDiff {
  if (!seen) {
    return { changed: true, added: [], removedIds: [], firstSeen: true };
  }
  if (seen.version === manifest.version) {
    return { changed: false, added: [], removedIds: [], firstSeen: false };
  }
  const seenIds = new Set(seen.ids);
  const currentIds = new Set(manifest.entries.map((e) => e.id));
  return {
    changed: true,
    added: manifest.entries.filter((e) => !seenIds.has(e.id)),
    removedIds: seen.ids.filter((id) => !currentIds.has(id)),
    firstSeen: false,
  };
}

/** Registro para gravar na memória do agente (preferências do usuário). */
export function manifestSeenRecord(manifest: CapabilityManifest): ManifestSeen {
  return { version: manifest.version, ids: manifest.entries.map((e) => e.id) };
}

const CATEGORY_LABEL: Record<string, string> = {
  tela: "Telas",
  avatar: "Avatares do agente",
  capacidade: "Capacidades de conectores",
  tool: "Ferramentas internas",
  ferramenta: "Ferramentas do agente (registro)",
  esforco: "Níveis de esforço",
  modelo: "Modelos do chat",
};

/**
 * Resumo honesto das ferramentas do registro para o usuário
 * (system.capabilities.manifest): ligadas executam de verdade; as
 * demais estão desenhadas e entram por fatia — declarar, não simular.
 */
export function buildCapabilitiesReply(): string {
  const environment = detectToolEnvironment();
  const byState = (state: string) =>
    AGENT_TOOL_REGISTRY.filter(
      (t) => resolveHonestToolState(t, environment).state === state
    );
  const chat = listChatExecutableAgentTools();
  const other = byState("outra-superficie");
  const registry = byState("registro-sem-executor");
  const unavailable = byState("indisponivel");
  const lines = [
    `Pelo chat eu executo de verdade ${chat.length} ferramentas (despacho real, com evidência):`,
    ...chat.map((t) => `- \`${t.name}\` — ${t.description}`),
    "",
    `Outras ${other.length} existem em outra superfície (conector, navegador, runtime de missão, tela ou card de aprovação) — não prometo executá-las pelo chat; quando o caminho for um conector, depende de ele estar conectado na sua conta e escrita pede aprovação.`,
    `${registry.length} estão só no catálogo de ${AGENT_TOOL_REGISTRY.length} ferramentas, ainda sem executor — quando você pedir uma dessas, eu declaro o estado real em vez de fingir que fiz. Exemplo: gerar link de afiliado continua etapa manual sua no portal do Mercado Livre.`,
    `${unavailable.length} estão indisponíveis neste ambiente (futuro com servidor: acendem quando o Plutão migrar para VPS; ambiente detectado hoje: servidor persistente ${environment["servidor-persistente"] ? "presente" : "ausente"}).`,
    "Capacidade registrada não é capacidade provada: prova é teste real no seu aparelho.",
  ];
  return lines.join("\n");
}

/**
 * Bloco de sistema com o inventário real do manifesto + novidades desde a
 * última versão vista. É a fonte do agente para "o que existe / o que
 * mudou" — responder fora daqui é inventar.
 */
export function buildManifestSystemBlock(
  manifest: CapabilityManifest,
  diff: ManifestDiff
): string {
  const byCategory = new Map<string, CapabilityManifestEntry[]>();
  for (const entry of manifest.entries) {
    const category = entry.id.split(":")[0];
    const list = byCategory.get(category) ?? [];
    list.push(entry);
    byCategory.set(category, list);
  }
  const inventory = [...byCategory.entries()]
    .map(([category, list]) => {
      const names =
        category === "avatar" || category === "tela" || category === "esforco" || category === "modelo"
          ? list.map((e) => e.label).join(", ")
          : `${list.length} registrada(s)`;
      return `- ${CATEGORY_LABEL[category] ?? category}: ${names}`;
    })
    .join("\n");

  const environment = detectToolEnvironment();
  const countState = (state: string) =>
    AGENT_TOOL_REGISTRY.filter(
      (t) => resolveHonestToolState(t, environment).state === state
    ).length;
  const executableTools = listChatExecutableAgentTools()
    .map((t) => t.name)
    .join(", ");
  const lines = [
    `MANIFESTO DE CAPACIDADES (versão ${manifest.version}, gerado do código deste deploy — fonte da verdade do que existe):`,
    inventory,
    `- Executor real pelo chat (só estas; evidência registrada): ${executableTools}.`,
    `- Capacidade honesta do catálogo de ${AGENT_TOOL_REGISTRY.length}: ${countState("executor-chat")} executor-chat, ${countState("outra-superficie")} em outra superfície (conector/navegador/runtime/tela/card — não prometer pelo chat; conector depende de conectado), ${countState("registro-sem-executor")} só registro sem executor, ${countState("indisponivel")} indisponíveis neste ambiente. Registrado não é provado: declare o estado em vez de simular.`,
    "- Perguntou o que você pode fazer ou pediu algo fora daqui: responda a partir deste inventário e declare o que não existe.",
  ];

  if (diff.changed && !diff.firstSeen && (diff.added.length > 0 || diff.removedIds.length > 0)) {
    const added = diff.added
      .slice(0, 20)
      .map((e) => `${e.label}${e.detail ? ` (${e.detail})` : ""}`)
      .join("; ");
    lines.push(
      `NOVIDADES desde a última conversa (o sistema foi atualizado e sua memória já foi sincronizada): ${
        diff.added.length ? `entrou: ${added}` : "nada novo entrou"
      }${diff.removedIds.length ? `; saiu: ${diff.removedIds.slice(0, 10).join(", ")}` : ""}. ` +
        "Use isso naturalmente se for relevante; não anuncie sem motivo."
    );
  }

  return lines.join("\n");
}
