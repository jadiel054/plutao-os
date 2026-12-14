/**
 * Fatia C — persistência de arquivos/skills: ownership duplo, limites e
 * comportamento sem a migration 0055 ("ainda não ativado", sem quebrar).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  selectRows: [] as unknown[],
  deleteRows: [] as unknown[],
  whereArgs: [] as unknown[],
  insertedValues: [] as unknown[],
  failWith: null as Error | null,
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...parts: unknown[]) => ({ op: "and", parts }),
  asc: (col: unknown) => ({ op: "asc", col }),
}));

vi.mock("@plutao/db", () => ({
  botFiles: {
    __table: "bot_files",
    id: "bot_files.id",
    botId: "bot_files.bot_id",
    userId: "bot_files.user_id",
    fileName: "bot_files.file_name",
    kind: "bot_files.kind",
    mimeType: "bot_files.mime_type",
    sizeBytes: "bot_files.size_bytes",
    extractedText: "bot_files.extracted_text",
    extractedChars: "bot_files.extracted_chars",
    truncated: "bot_files.truncated",
    createdAt: "bot_files.created_at",
  },
  botSkills: {
    __table: "bot_skills",
    id: "bot_skills.id",
    botId: "bot_skills.bot_id",
    userId: "bot_skills.user_id",
    skillSlug: "bot_skills.skill_slug",
    enabled: "bot_skills.enabled",
  },
}));

vi.mock("@/lib/db", () => ({
  getDb: () => {
    if (h.failWith) throw h.failWith;
    const chain = {
      from: () => chain,
      where: (cond: unknown) => {
        h.whereArgs.push(cond);
        return chain;
      },
      orderBy: () => chain,
      limit: async () => h.selectRows,
      then: (resolve: (rows: unknown[]) => void) => resolve(h.selectRows),
    };
    return {
      select: () => chain,
      insert: () => ({
        values: (values: unknown) => {
          h.insertedValues.push(values);
          return {
            returning: async () => [{ id: "file-1", ...(values as object) }],
            onConflictDoUpdate: async () => undefined,
          };
        },
      }),
      delete: () => ({
        where: (cond: unknown) => {
          h.whereArgs.push(cond);
          return { returning: async () => h.deleteRows };
        },
      }),
    };
  },
}));

import {
  addBotFile,
  deleteBotFile,
  isBotExtrasNotActivatedError,
  listBotFiles,
  listEnabledBotSkillSlugs,
  loadBotPromptExtras,
  setBotSkillEnabled,
} from "../botExtrasStore";
import { BOT_FILE_LIMITS } from "../botFiles";

function whereJson(): string {
  return JSON.stringify(h.whereArgs);
}

beforeEach(() => {
  h.selectRows = [];
  h.deleteRows = [];
  h.whereArgs = [];
  h.insertedValues = [];
  h.failWith = null;
});

describe("ownership duplo (user_id + bot_id) em toda operação", () => {
  it("listar arquivos filtra por bot e dono", async () => {
    h.selectRows = [{ id: "f1", fileName: "a.pdf" }];
    const result = await listBotFiles("bot-1", "user-1");
    expect(result.activated).toBe(true);
    expect(whereJson()).toContain("bot_files.bot_id");
    expect(whereJson()).toContain("bot-1");
    expect(whereJson()).toContain("bot_files.user_id");
    expect(whereJson()).toContain("user-1");
  });

  it("remover arquivo de outro dono não encontra (filtro inclui id+bot+dono)", async () => {
    h.deleteRows = [];
    const result = await deleteBotFile("bot-1", "user-2", "file-9");
    expect(result).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(whereJson()).toContain("file-9");
    expect(whereJson()).toContain("bot-1");
    expect(whereJson()).toContain("user-2");
  });

  it("skills ligadas filtram por bot e dono; só enabled=true conta", async () => {
    h.selectRows = [
      { skillSlug: "revisao-critica", enabled: true },
      { skillSlug: "planilhas-e-dados", enabled: false },
    ];
    const result = await listEnabledBotSkillSlugs("bot-1", "user-1");
    expect(result).toEqual({ activated: true, enabledSlugs: ["revisao-critica"] });
    expect(whereJson()).toContain("bot_skills.user_id");
  });

  it("loadBotPromptExtras resolve skill pelo catálogo e ignora slug desconhecido", async () => {
    h.selectRows = [{ skillSlug: "revisao-critica", enabled: true }];
    // select de arquivos e de skills compartilham o mock: arquivos vêm sem
    // extractedText válido no formato esperado? Aqui o mesmo array alimenta
    // os dois; o que importa é a skill resolvida com instruções do catálogo.
    const extras = await loadBotPromptExtras("bot-1", "user-1");
    expect(extras.skills).toHaveLength(1);
    expect(extras.skills[0].slug).toBe("revisao-critica");
    expect(extras.skills[0].instructions.length).toBeGreaterThan(300);
  });
});

describe("limites", () => {
  it("arquivo além do teto por bot é recusado sem inserir", async () => {
    h.selectRows = Array.from({ length: BOT_FILE_LIMITS.maxFilesPerBot }, (_, i) => ({ id: `f${i}` }));
    const result = await addBotFile("bot-1", "user-1", {
      fileName: "a.txt",
      kind: "text",
      mimeType: "text/plain",
      sizeBytes: 10,
      extractedText: "oi",
      truncated: false,
    });
    expect(result).toEqual({ ok: false, code: "LIMIT_REACHED" });
    expect(h.insertedValues).toHaveLength(0);
  });

  it("skill fora do catálogo é recusada sem tocar o banco", async () => {
    const result = await setBotSkillEnabled("bot-1", "user-1", "skill-inventada", true);
    expect(result).toEqual({ ok: false, code: "UNKNOWN_SKILL" });
    expect(h.insertedValues).toHaveLength(0);
  });
});

describe("sem a migration 0055: ainda não ativado, sem quebrar", () => {
  const missing = Object.assign(new Error('relation "bot_files" does not exist'), { code: "42P01" });

  it("detecta erro de tabela inexistente", () => {
    expect(isBotExtrasNotActivatedError(missing)).toBe(true);
    expect(isBotExtrasNotActivatedError(new Error("timeout"))).toBe(false);
  });

  it("listas respondem activated:false e extras de prompt vêm vazios", async () => {
    h.failWith = missing;
    expect(await listBotFiles("bot-1", "user-1")).toEqual({ activated: false, files: [] });
    expect(await listEnabledBotSkillSlugs("bot-1", "user-1")).toEqual({
      activated: false,
      enabledSlugs: [],
    });
    expect(await loadBotPromptExtras("bot-1", "user-1")).toEqual({ files: [], skills: [] });
    expect(
      await addBotFile("bot-1", "user-1", {
        fileName: "a.txt",
        kind: "text",
        mimeType: null,
        sizeBytes: 1,
        extractedText: "x",
        truncated: false,
      })
    ).toEqual({ ok: false, code: "NOT_ACTIVATED" });
    expect(await setBotSkillEnabled("bot-1", "user-1", "revisao-critica", true)).toEqual({
      ok: false,
      code: "NOT_ACTIVATED",
    });
  });
});
