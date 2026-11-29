/**
 * Validação de payloads de bots (/api/bots POST/PATCH).
 *
 * Cobre: defaults seguros na criação, limites de tamanho, allowlist de
 * ferramentas (fail-closed), catálogo de modelos em nuvem, normalização do
 * conhecimento, semântica parcial do PATCH e sanitização de segredos.
 * Sem banco: o módulo é puro de propósito.
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_BOT_TOOLS,
  BOT_LIMITS,
  normalizeBotToolIds,
  unknownBotToolIds,
} from "../constants";
import {
  archivePatch,
  isKnownCloudModelId,
  normalizeKnowledge,
  validateBotCreate,
  validateBotUpdate,
} from "../validation";

function expectCreateOk(body: unknown) {
  const result = validateBotCreate(body);
  if (!result.ok) throw new Error(`esperava payload válido, veio: ${result.error}`);
  return result.value;
}

describe("validateBotCreate", () => {
  it("cria bot com defaults seguros (ferramentas padrão, memória ligada, ativo)", () => {
    const bot = expectCreateOk({ name: "Atlas" });
    expect(bot.name).toBe("Atlas");
    expect(bot.tools).toEqual([...DEFAULT_BOT_TOOLS]);
    expect(bot.memoryEnabled).toBe(true);
    expect(bot.status).toBe("active");
    expect(bot.description).toBeNull();
    expect(bot.instructions).toBeNull();
    expect(bot.model).toBeNull();
    expect(bot.knowledge).toEqual([]);
    expect(bot.welcomeMessage).toBeNull();
    expect(bot.avatar).toBeNull();
  });

  it("recusa corpo que não é objeto", () => {
    for (const body of [null, undefined, [], "Atlas", 42]) {
      const result = validateBotCreate(body);
      expect(result.ok).toBe(false);
    }
  });

  it("exige nome com pelo menos 2 caracteres e normaliza espaços", () => {
    const short = validateBotCreate({ name: " A " });
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.field).toBe("name");

    expect(expectCreateOk({ name: "  Atlas   Mentor " }).name).toBe("Atlas Mentor");
  });

  it("trunca nome no limite do catálogo", () => {
    const bot = expectCreateOk({ name: "x".repeat(200) });
    expect(bot.name).toHaveLength(BOT_LIMITS.name);
  });

  it("recusa ferramenta fora da allowlist (fail-closed)", () => {
    const result = validateBotCreate({ name: "Atlas", tools: ["note", "terminal"] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.field).toBe("tools");
      expect(result.error).toContain("terminal");
    }
  });

  it("recusa ferramentas que não são lista", () => {
    const result = validateBotCreate({ name: "Atlas", tools: "note" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.field).toBe("tools");
  });

  it("normaliza ferramentas: deduplica, minúsculas e ordem do catálogo", () => {
    const bot = expectCreateOk({ name: "Atlas", tools: ["GitHub", "note", "note"] });
    expect(bot.tools).toEqual(["note", "github"]);
  });

  it("aceita todas as ferramentas da allowlist, inclusive as de risco alto", () => {
    const bot = expectCreateOk({ name: "Atlas", tools: ["process", "filesystem", "exports"] });
    expect(bot.tools).toEqual(["filesystem", "process", "exports"]);
  });

  it("aceita modelo de nuvem do catálogo e recusa modelo desconhecido/local", () => {
    expect(isKnownCloudModelId("openai/gpt-4o")).toBe(true);
    expect(isKnownCloudModelId("Xenova/all-MiniLM-L6-v2")).toBe(false);

    expect(expectCreateOk({ name: "Atlas", model: "openai/gpt-4o" }).model).toBe("openai/gpt-4o");

    const local = validateBotCreate({ name: "Atlas", model: "Xenova/all-MiniLM-L6-v2" });
    expect(local.ok).toBe(false);
    if (!local.ok) expect(local.field).toBe("model");

    expect(expectCreateOk({ name: "Atlas", model: "" }).model).toBeNull();
  });

  it("aceita apenas status do ciclo de vida", () => {
    expect(expectCreateOk({ name: "Atlas", status: "draft" }).status).toBe("draft");
    const invalid = validateBotCreate({ name: "Atlas", status: "deleted" });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.field).toBe("status");
  });

  it("trunca os campos livres nos limites do catálogo", () => {
    const bot = expectCreateOk({
      name: "Atlas",
      description: "d".repeat(BOT_LIMITS.description + 50),
      instructions: "i".repeat(BOT_LIMITS.instructions + 100),
      welcomeMessage: "w".repeat(BOT_LIMITS.welcomeMessage + 10),
      avatar: "abcdefghij",
    });
    expect(bot.description).toHaveLength(BOT_LIMITS.description);
    expect(bot.instructions).toHaveLength(BOT_LIMITS.instructions);
    expect(bot.welcomeMessage).toHaveLength(BOT_LIMITS.welcomeMessage);
    expect(bot.avatar).toBe("abcdefgh");
  });

  it("mascara segredos em campos livres antes de persistir", () => {
    const bot = expectCreateOk({
      name: "Atlas",
      instructions: "Use a chave sk_live_abcdef1234567890 para consultar.",
    });
    expect(bot.instructions).not.toContain("sk_live_abcdef1234567890");
    // A máscara central preserva o prefixo do provedor e esconde o segredo.
    expect(bot.instructions).toContain("sk_live****7890");
  });

  it("normaliza a base de conhecimento (id estável, título padrão, vazios descartados)", () => {
    const knowledge = normalizeKnowledge([
      { id: "kb-1", title: "Preços", content: "Plano base custa R$ 29." },
      { title: "", content: "" },
      { title: "Sem id", content: "Conteúdo" },
    ]);
    expect(knowledge.ok).toBe(true);
    if (!knowledge.ok) return;
    expect(knowledge.value).toHaveLength(2);
    expect(knowledge.value[0]).toMatchObject({ id: "kb-1", title: "Preços" });
    expect(knowledge.value[1].id).toMatch(/.+/);
    expect(knowledge.value[1].title).toBe("Sem id");
  });

  it("recusa conhecimento acima do limite e entradas malformadas", () => {
    const many = Array.from({ length: BOT_LIMITS.knowledgeItems + 1 }, (_, i) => ({
      title: `t${i}`,
      content: "c",
    }));
    const over = validateBotCreate({ name: "Atlas", knowledge: many });
    expect(over.ok).toBe(false);

    const malformed = validateBotCreate({ name: "Atlas", knowledge: ["texto solto"] });
    expect(malformed.ok).toBe(false);
  });
});

describe("validateBotUpdate", () => {
  it("recusa corpo sem nenhum campo conhecido", () => {
    const empty = validateBotUpdate({});
    expect(empty.ok).toBe(false);

    const unknown = validateBotUpdate({ hack: true, kind: "primary" });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error).toContain("Nenhum campo válido");
  });

  it("aplica só os campos enviados (PATCH parcial)", () => {
    const result = validateBotUpdate({ name: "Novo nome" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ name: "Novo nome" });
  });

  it("null limpa campos opcionais de forma explícita", () => {
    const result = validateBotUpdate({ model: null, instructions: null, welcomeMessage: "" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.model).toBeNull();
      expect(result.value.instructions).toBeNull();
      expect(result.value.welcomeMessage).toBeNull();
    }
  });

  it("valida ferramentas e modelo como na criação", () => {
    const tool = validateBotUpdate({ tools: ["shell"] });
    expect(tool.ok).toBe(false);

    const model = validateBotUpdate({ model: "modelo-inexistente" });
    expect(model.ok).toBe(false);

    const ok = validateBotUpdate({ tools: ["process"], model: "openai/gpt-4o" });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value).toMatchObject({ tools: ["process"], model: "openai/gpt-4o" });
  });

  it("aceita status do ciclo de vida e recusa valor inválido", () => {
    const archived = validateBotUpdate({ status: "archived" });
    expect(archived.ok).toBe(true);
    if (archived.ok) expect(archived.value.status).toBe("archived");

    expect(validateBotUpdate({ status: "off" }).ok).toBe(false);
  });
});

describe("helpers de ciclo de vida", () => {
  it("arquivar/restaurar mantém status e isArchived coerentes", () => {
    expect(archivePatch(true)).toEqual({ isArchived: true, status: "archived" });
    expect(archivePatch(false)).toEqual({ isArchived: false, status: "active" });
  });

  it("normalizeBotToolIds e unknownBotToolIds concordam sobre a allowlist", () => {
    expect(normalizeBotToolIds(["GitHub", "note", "note", 42, ""])).toEqual(["note", "github"]);
    expect(normalizeBotToolIds("note")).toEqual([]);
    expect(unknownBotToolIds(["github", "nope", "  "])).toEqual(["nope"]);
    expect(unknownBotToolIds(undefined)).toEqual([]);
  });
});
