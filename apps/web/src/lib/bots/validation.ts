/**
 * Validação de payloads de bots personalizados.
 *
 * Validação manual no padrão das rotas existentes (o repo só usa Zod no MCP),
 * centralizada aqui para ser testável sem banco e para que a API e o editor
 * compartilhem os mesmos limites. Todo input é não confiável: campos
 * desconhecidos são ignorados, ferramentas fora da allowlist são recusadas e
 * textos passam pela sanitização central (segredos mascarados, sem quebras).
 */
import { PRESET_MODELS } from "@plutao/domain";
import { sanitizeText, sanitizeTitle } from "@/lib/security/sanitize";
import {
  BOT_LIMITS,
  DEFAULT_BOT_TOOLS,
  isBotStatus,
  normalizeBotToolIds,
  unknownBotToolIds,
  type BotStatus,
} from "./constants";

export type BotKnowledgeEntry = {
  id: string;
  title: string;
  content: string;
};

export type BotCreateInput = {
  name: string;
  description: string | null;
  avatar: string | null;
  instructions: string | null;
  tools: string[];
  knowledge: BotKnowledgeEntry[];
  model: string | null;
  memoryEnabled: boolean;
  welcomeMessage: string | null;
  status: BotStatus;
};

export type BotUpdateInput = Partial<BotCreateInput>;

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; field?: string };

const CLOUD_MODEL_IDS = new Set(
  PRESET_MODELS.filter((model) => model.providerType === "cloud").map((model) => model.id)
);

export function isKnownCloudModelId(modelId: string): boolean {
  return CLOUD_MODEL_IDS.has(modelId);
}

export function listCloudModelOptions(): Array<{ id: string; name: string }> {
  return PRESET_MODELS.filter((model) => model.providerType === "cloud").map((model) => ({
    id: model.id,
    name: model.name,
  }));
}

function asRecord(body: unknown): Record<string, unknown> | null {
  return body !== null && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

function cleanLine(raw: unknown, maxLen: number): string {
  return sanitizeTitle(raw ?? "", maxLen);
}

function cleanBlock(raw: unknown, maxLen: number): string {
  return sanitizeText(raw ?? "").trim().slice(0, maxLen);
}

function newKnowledgeId(): string {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `kb_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  }
}

/** Normaliza a base de conhecimento (aceita strings legadas? não: formato estrito). */
export function normalizeKnowledge(
  raw: unknown
): ValidationResult<BotKnowledgeEntry[]> {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, error: "Conhecimento deve ser uma lista de entradas.", field: "knowledge" };
  }
  if (raw.length > BOT_LIMITS.knowledgeItems) {
    return {
      ok: false,
      error: `O bot pode ter no máximo ${BOT_LIMITS.knowledgeItems} entradas de conhecimento.`,
      field: "knowledge",
    };
  }
  const entries: BotKnowledgeEntry[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) {
      return { ok: false, error: "Entrada de conhecimento inválida.", field: "knowledge" };
    }
    const title = cleanLine(record.title, BOT_LIMITS.knowledgeTitle);
    const content = cleanBlock(record.content, BOT_LIMITS.knowledgeContent);
    if (!title && !content) continue;
    entries.push({
      id:
        typeof record.id === "string" && record.id.trim()
          ? record.id.trim().slice(0, 64)
          : newKnowledgeId(),
      title: title || "Sem título",
      content,
    });
  }
  return { ok: true, value: entries };
}

function validateTools(raw: unknown): ValidationResult<string[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "Ferramentas devem ser uma lista.", field: "tools" };
  }
  const unknown = unknownBotToolIds(raw);
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `Ferramenta não permitida: ${unknown.join(", ")}.`,
      field: "tools",
    };
  }
  return { ok: true, value: normalizeBotToolIds(raw) };
}

function validateModel(raw: unknown): ValidationResult<string | null> {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") {
    return { ok: false, error: "Modelo inválido.", field: "model" };
  }
  const id = raw.trim();
  if (!isKnownCloudModelId(id)) {
    return {
      ok: false,
      error: "Modelo desconhecido. Escolha um modelo de nuvem do catálogo ou deixe o padrão da conta.",
      field: "model",
    };
  }
  return { ok: true, value: id };
}

function validateName(raw: unknown): ValidationResult<string> {
  const name = cleanLine(raw, BOT_LIMITS.name);
  if (name.length < 2) {
    return { ok: false, error: "O nome do bot precisa ter pelo menos 2 caracteres.", field: "name" };
  }
  return { ok: true, value: name };
}

/** POST /api/bots */
export function validateBotCreate(body: unknown): ValidationResult<BotCreateInput> {
  const record = asRecord(body);
  if (!record) return { ok: false, error: "Corpo da requisição inválido." };

  const name = validateName(record.name);
  if (!name.ok) return name;

  const tools = validateTools(record.tools === undefined ? [...DEFAULT_BOT_TOOLS] : record.tools);
  if (!tools.ok) return tools;

  const knowledge = normalizeKnowledge(record.knowledge);
  if (!knowledge.ok) return knowledge;

  const model = validateModel(record.model);
  if (!model.ok) return model;

  let status: BotStatus = "active";
  if (record.status !== undefined) {
    if (!isBotStatus(record.status)) {
      return { ok: false, error: "Status inválido.", field: "status" };
    }
    status = record.status === "archived" ? "archived" : record.status;
  }

  return {
    ok: true,
    value: {
      name: name.value,
      description: cleanBlock(record.description, BOT_LIMITS.description) || null,
      avatar: cleanLine(record.avatar, BOT_LIMITS.avatar) || null,
      instructions: cleanBlock(record.instructions, BOT_LIMITS.instructions) || null,
      tools: tools.value,
      knowledge: knowledge.value,
      model: model.value,
      memoryEnabled: record.memoryEnabled === undefined ? true : record.memoryEnabled !== false,
      welcomeMessage: cleanBlock(record.welcomeMessage, BOT_LIMITS.welcomeMessage) || null,
      status,
    },
  };
}

/**
 * PATCH /api/bots/[id] — só os campos enviados são alterados.
 * `model: null`, `instructions: null` etc. limpam o campo (semântica explícita).
 */
export function validateBotUpdate(body: unknown): ValidationResult<BotUpdateInput> {
  const record = asRecord(body);
  if (!record) return { ok: false, error: "Corpo da requisição inválido." };

  const patch: BotUpdateInput = {};

  if (record.name !== undefined) {
    const name = validateName(record.name);
    if (!name.ok) return name;
    patch.name = name.value;
  }
  if (record.description !== undefined) {
    patch.description = cleanBlock(record.description, BOT_LIMITS.description) || null;
  }
  if (record.avatar !== undefined) {
    patch.avatar = cleanLine(record.avatar, BOT_LIMITS.avatar) || null;
  }
  if (record.instructions !== undefined) {
    patch.instructions = cleanBlock(record.instructions, BOT_LIMITS.instructions) || null;
  }
  if (record.tools !== undefined) {
    const tools = validateTools(record.tools);
    if (!tools.ok) return tools;
    patch.tools = tools.value;
  }
  if (record.knowledge !== undefined) {
    const knowledge = normalizeKnowledge(record.knowledge);
    if (!knowledge.ok) return knowledge;
    patch.knowledge = knowledge.value;
  }
  if (record.model !== undefined) {
    const model = validateModel(record.model);
    if (!model.ok) return model;
    patch.model = model.value;
  }
  if (record.memoryEnabled !== undefined) {
    patch.memoryEnabled = record.memoryEnabled !== false;
  }
  if (record.welcomeMessage !== undefined) {
    patch.welcomeMessage = cleanBlock(record.welcomeMessage, BOT_LIMITS.welcomeMessage) || null;
  }
  if (record.status !== undefined) {
    if (!isBotStatus(record.status)) {
      return { ok: false, error: "Status inválido.", field: "status" };
    }
    patch.status = record.status;
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: "Nenhum campo válido para atualizar." };
  }
  return { ok: true, value: patch };
}

/** Arquivar/restaurar é sempre coerente: isArchived e status andam juntos. */
export function archivePatch(archived: boolean): { isArchived: boolean; status: BotStatus } {
  return archived
    ? { isArchived: true, status: "archived" }
    : { isArchived: false, status: "active" };
}
