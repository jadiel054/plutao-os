/**
 * Persistência de arquivos e skills do bot (Fatia C, migration 0055).
 *
 * Ownership duplo em tudo: toda leitura/escrita filtra por user_id E
 * bot_id — arquivo/skill de outro dono simplesmente não existe aqui.
 *
 * Sem a migration aplicada, as tabelas não existem: as funções retornam
 * `activated: false` (telas dizem "ainda não ativado") em vez de quebrar,
 * e os carregadores de prompt retornam vazio — chat e missões seguem
 * exatamente como hoje.
 */
import { and, asc, eq } from "drizzle-orm";
import { botFiles, botSkills } from "@plutao/db";
import { getDb } from "@/lib/db";
import { BOT_FILE_LIMITS, type BotFileContextEntry } from "./botFiles";
import {
  SKILL_LIMITS,
  botSkillBySlug,
  type EnabledBotSkill,
} from "./skills";

/** Erro de tabela inexistente (migration 0055 ainda não aplicada). */
export function isBotExtrasNotActivatedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  if (code === "42P01") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /relation "(bot_files|bot_skills)" does not exist/i.test(message);
}

export type BotFileRecord = {
  id: string;
  botId: string;
  fileName: string;
  kind: string;
  mimeType: string | null;
  sizeBytes: number;
  extractedChars: number;
  truncated: boolean;
  createdAt: Date | null;
};

export type ListBotFilesResult =
  | { activated: true; files: BotFileRecord[] }
  | { activated: false; files: [] };

export async function listBotFiles(botId: string, userId: string): Promise<ListBotFilesResult> {
  try {
    const rows = await getDb()
      .select({
        id: botFiles.id,
        botId: botFiles.botId,
        fileName: botFiles.fileName,
        kind: botFiles.kind,
        mimeType: botFiles.mimeType,
        sizeBytes: botFiles.sizeBytes,
        extractedChars: botFiles.extractedChars,
        truncated: botFiles.truncated,
        createdAt: botFiles.createdAt,
      })
      .from(botFiles)
      .where(and(eq(botFiles.botId, botId), eq(botFiles.userId, userId)))
      .orderBy(asc(botFiles.createdAt));
    return { activated: true, files: rows as BotFileRecord[] };
  } catch (err) {
    if (isBotExtrasNotActivatedError(err)) return { activated: false, files: [] };
    console.error("[bots/files] list falhou", err);
    return { activated: false, files: [] };
  }
}

export type AddBotFileResult =
  | { ok: true; file: BotFileRecord }
  | { ok: false; code: "LIMIT_REACHED" | "NOT_ACTIVATED" | "PERSIST_FAILED" };

export async function addBotFile(
  botId: string,
  userId: string,
  input: {
    fileName: string;
    kind: string;
    mimeType: string | null;
    sizeBytes: number;
    extractedText: string;
    truncated: boolean;
  }
): Promise<AddBotFileResult> {
  try {
    const db = getDb();
    const existing = await db
      .select({ id: botFiles.id })
      .from(botFiles)
      .where(and(eq(botFiles.botId, botId), eq(botFiles.userId, userId)));
    if (existing.length >= BOT_FILE_LIMITS.maxFilesPerBot) {
      return { ok: false, code: "LIMIT_REACHED" };
    }
    const now = new Date();
    const inserted = await db
      .insert(botFiles)
      .values({
        userId,
        botId,
        fileName: input.fileName,
        kind: input.kind,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        extractedText: input.extractedText,
        extractedChars: input.extractedText.length,
        truncated: input.truncated,
        createdAt: now,
        updatedAt: now,
      })
      .returning({
        id: botFiles.id,
        botId: botFiles.botId,
        fileName: botFiles.fileName,
        kind: botFiles.kind,
        mimeType: botFiles.mimeType,
        sizeBytes: botFiles.sizeBytes,
        extractedChars: botFiles.extractedChars,
        truncated: botFiles.truncated,
        createdAt: botFiles.createdAt,
      });
    return { ok: true, file: inserted[0] as BotFileRecord };
  } catch (err) {
    if (isBotExtrasNotActivatedError(err)) return { ok: false, code: "NOT_ACTIVATED" };
    console.error("[bots/files] add falhou", err);
    return { ok: false, code: "PERSIST_FAILED" };
  }
}

export type DeleteBotFileResult =
  | { ok: true }
  | { ok: false; code: "NOT_FOUND" | "NOT_ACTIVATED" | "PERSIST_FAILED" };

export async function deleteBotFile(
  botId: string,
  userId: string,
  fileId: string
): Promise<DeleteBotFileResult> {
  try {
    const removed = await getDb()
      .delete(botFiles)
      .where(and(eq(botFiles.id, fileId), eq(botFiles.botId, botId), eq(botFiles.userId, userId)))
      .returning({ id: botFiles.id });
    return removed.length > 0 ? { ok: true } : { ok: false, code: "NOT_FOUND" };
  } catch (err) {
    if (isBotExtrasNotActivatedError(err)) return { ok: false, code: "NOT_ACTIVATED" };
    console.error("[bots/files] delete falhou", err);
    return { ok: false, code: "PERSIST_FAILED" };
  }
}

export type ListBotSkillsResult =
  | { activated: true; enabledSlugs: string[] }
  | { activated: false; enabledSlugs: [] };

export async function listEnabledBotSkillSlugs(
  botId: string,
  userId: string
): Promise<ListBotSkillsResult> {
  try {
    const rows = await getDb()
      .select({ skillSlug: botSkills.skillSlug, enabled: botSkills.enabled })
      .from(botSkills)
      .where(and(eq(botSkills.botId, botId), eq(botSkills.userId, userId)));
    return {
      activated: true,
      enabledSlugs: rows.filter((row) => row.enabled).map((row) => row.skillSlug),
    };
  } catch (err) {
    if (isBotExtrasNotActivatedError(err)) return { activated: false, enabledSlugs: [] };
    console.error("[bots/skills] list falhou", err);
    return { activated: false, enabledSlugs: [] };
  }
}

export type SetBotSkillResult =
  | { ok: true; slug: string; enabled: boolean }
  | { ok: false; code: "UNKNOWN_SKILL" | "LIMIT_REACHED" | "NOT_ACTIVATED" | "PERSIST_FAILED" };

export async function setBotSkillEnabled(
  botId: string,
  userId: string,
  slugRaw: unknown,
  enabled: boolean
): Promise<SetBotSkillResult> {
  const skill = botSkillBySlug(slugRaw);
  if (!skill) return { ok: false, code: "UNKNOWN_SKILL" };
  try {
    const db = getDb();
    if (enabled) {
      const current = await listEnabledBotSkillSlugs(botId, userId);
      if (!current.activated) return { ok: false, code: "NOT_ACTIVATED" };
      if (
        !current.enabledSlugs.includes(skill.slug) &&
        current.enabledSlugs.length >= SKILL_LIMITS.maxEnabledPerBot
      ) {
        return { ok: false, code: "LIMIT_REACHED" };
      }
    }
    const now = new Date();
    await db
      .insert(botSkills)
      .values({ userId, botId, skillSlug: skill.slug, enabled, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [botSkills.botId, botSkills.skillSlug],
        set: { enabled, updatedAt: now },
      });
    return { ok: true, slug: skill.slug, enabled };
  } catch (err) {
    if (isBotExtrasNotActivatedError(err)) return { ok: false, code: "NOT_ACTIVATED" };
    console.error("[bots/skills] set falhou", err);
    return { ok: false, code: "PERSIST_FAILED" };
  }
}

/**
 * Extras de prompt do bot (arquivos + skills ligadas), prontos para
 * buildBotContextBlock / serializeBotMissionContext. Nunca lança:
 * sem migration ou com falha de banco, retorna vazio e o prompt segue
 * como hoje. O teto de caracteres é aplicado na montagem do bloco.
 */
export async function loadBotPromptExtras(
  botId: string,
  userId: string
): Promise<{ files: BotFileContextEntry[]; skills: EnabledBotSkill[] }> {
  const empty = { files: [] as BotFileContextEntry[], skills: [] as EnabledBotSkill[] };
  try {
    const db = getDb();
    const [fileRows, skillState] = await Promise.all([
      db
        .select({
          fileName: botFiles.fileName,
          kind: botFiles.kind,
          extractedText: botFiles.extractedText,
          truncated: botFiles.truncated,
        })
        .from(botFiles)
        .where(and(eq(botFiles.botId, botId), eq(botFiles.userId, userId)))
        .orderBy(asc(botFiles.createdAt))
        .limit(BOT_FILE_LIMITS.maxFilesPerBot),
      listEnabledBotSkillSlugs(botId, userId),
    ]);
    const skills = skillState.enabledSlugs
      .map((slug) => botSkillBySlug(slug))
      .filter((skill): skill is NonNullable<typeof skill> => skill !== null)
      .map((skill) => ({ slug: skill.slug, name: skill.name, instructions: skill.instructions }));
    return { files: fileRows as BotFileContextEntry[], skills };
  } catch (err) {
    if (!isBotExtrasNotActivatedError(err)) {
      console.error("[bots/extras] load falhou (segue sem arquivos/skills)", err);
    }
    return empty;
  }
}
