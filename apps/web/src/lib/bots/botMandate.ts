/**
 * Mandato por bot (F4 do executor, servidor).
 *
 * Tabela `bot_mandates` (migration 0051): autorização prévia escopada
 * do Jadiel a um bot para uma capability canônica, com constraints,
 * expiração e revogação. Nesta fatia o mandato vivo é o de publicação
 * no Instagram (`meta.instagram_publish_reel`); o desenho é genérico
 * para F5 (YouTube) reusar sem tabela nova.
 *
 * Degradação honesta: sem a tabela, leitura devolve
 * `tableExists: false` e nenhuma publicação é autorizada por mandato
 * (fail-closed) — o painel explica em vez de fingir.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { botMandates } from "@plutao/db";
import { getDb } from "@/lib/db";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import {
  ASSISTED_LOGIN_CAPABILITY,
  INSTAGRAM_PUBLISH_CAPABILITY,
  YOUTUBE_PUBLISH_CAPABILITY,
  evaluateAssistedLoginMandate,
  parseAssistedLoginConstraints,
  parseInstagramPublishConstraints,
  type AssistedLoginConstraints,
  type BotMandateRecord,
  type InstagramPublishConstraints,
} from "./botMandateView";
import { getOrCreateStoreBotAgent } from "./storeChat";

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?bot_mandates"? does not exist/i.test(text);
}

type BotMandateRow = typeof botMandates.$inferSelect;

export function toBotMandateRecord(row: BotMandateRow): BotMandateRecord {
  return {
    id: row.id,
    capability: row.capability,
    constraints: parseInstagramPublishConstraints(row.constraints),
    assistedLogin: parseAssistedLoginConstraints(row.constraints),
    grantedBy: row.grantedBy,
    expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : row.expiresAt,
    revokedAt: row.revokedAt instanceof Date ? row.revokedAt.toISOString() : row.revokedAt,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

export type BotMandateListing = {
  tableExists: boolean;
  mandate: BotMandateRecord | null;
};

/** Mandato ativo (não revogado) do Bot Loja para a capability. */
export async function getActiveBotMandate(
  userId: string,
  capability: string = INSTAGRAM_PUBLISH_CAPABILITY
): Promise<BotMandateListing> {
  const bot = await getOrCreateStoreBotAgent(userId);
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botMandates)
      .where(
        and(
          eq(botMandates.userId, userId),
          eq(botMandates.botId, bot.id),
          eq(botMandates.capability, capability),
          isNull(botMandates.revokedAt)
        )
      )
      .orderBy(desc(botMandates.updatedAt))
      .limit(1);
    return { tableExists: true, mandate: rows[0] ? toBotMandateRecord(rows[0]) : null };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, mandate: null };
    throw error;
  }
}

export type UpsertBotMandateResult =
  | { ok: true; mandate: BotMandateRecord }
  | { ok: false; code: "TABLE_MISSING"; message: string };

/** Concede ou atualiza os limites do mandato de uma capability. */
export async function upsertBotMandate(
  userId: string,
  capability: string,
  constraints: InstagramPublishConstraints
): Promise<UpsertBotMandateResult> {
  const bot = await getOrCreateStoreBotAgent(userId);
  const normalized = parseInstagramPublishConstraints(constraints);
  try {
    const db = getDb();
    const existing = await db
      .select()
      .from(botMandates)
      .where(
        and(
          eq(botMandates.userId, userId),
          eq(botMandates.botId, bot.id),
          eq(botMandates.capability, capability),
          isNull(botMandates.revokedAt)
        )
      )
      .limit(1);
    if (existing[0]) {
      const updated = await db
        .update(botMandates)
        .set({ constraints: normalized, updatedAt: new Date() })
        .where(eq(botMandates.id, existing[0].id))
        .returning();
      return { ok: true, mandate: toBotMandateRecord(updated[0]) };
    }
    const inserted = await db
      .insert(botMandates)
      .values({
        userId,
        botId: bot.id,
        capability,
        constraints: normalized,
        grantedBy: "jadiel",
      })
      .returning();
    return { ok: true, mandate: toBotMandateRecord(inserted[0]) };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message: "Mandatos ainda não ativados (migration 0051 aguardando aplicação).",
      };
    }
    throw error;
  }
}

export async function upsertInstagramMandate(
  userId: string,
  constraints: InstagramPublishConstraints
): Promise<UpsertBotMandateResult> {
  return upsertBotMandate(userId, INSTAGRAM_PUBLISH_CAPABILITY, constraints);
}

export async function upsertYoutubeMandate(
  userId: string,
  constraints: InstagramPublishConstraints
): Promise<UpsertBotMandateResult> {
  return upsertBotMandate(userId, YOUTUBE_PUBLISH_CAPABILITY, constraints);
}

/** Revoga o mandato ativo da capability (histórico fica). */
export async function revokeBotMandate(userId: string, capability: string): Promise<boolean> {
  const bot = await getOrCreateStoreBotAgent(userId);
  try {
    const db = getDb();
    const updated = await db
      .update(botMandates)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(botMandates.userId, userId),
          eq(botMandates.botId, bot.id),
          eq(botMandates.capability, capability),
          isNull(botMandates.revokedAt)
        )
      )
      .returning({ id: botMandates.id });
    return updated.length > 0;
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

/**
 * Revalidação do mandato pelo guardWrite: a linha existe, é do
 * usuário/bot, capability canônica casa, não revogada nem expirada.
 * Tabela ausente → null (fail-closed: cai para card humano/recusa).
 * Não valida constraints de domínio (teto/declarada) — isso é do
 * serviço da capability, antes de chamar o guard.
 */
export async function findValidMandateForGuard(input: {
  userId: string;
  botId: string;
  capability: string;
  mandateId: string;
}): Promise<{ id: string } | null> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botMandates)
      .where(
        and(
          eq(botMandates.id, input.mandateId),
          eq(botMandates.userId, input.userId),
          eq(botMandates.botId, input.botId),
          eq(botMandates.capability, input.capability),
          isNull(botMandates.revokedAt)
        )
      )
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    if (row.expiresAt && row.expiresAt <= new Date()) return null;
    return { id: row.id };
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export async function revokeInstagramMandate(userId: string): Promise<boolean> {
  return revokeBotMandate(userId, INSTAGRAM_PUBLISH_CAPABILITY);
}

export async function revokeYoutubeMandate(userId: string): Promise<boolean> {
  return revokeBotMandate(userId, YOUTUBE_PUBLISH_CAPABILITY);
}

/** Mandato ativo de QUALQUER bot para a capability (F6). Fail-closed. */
export async function hasActiveBotMandateForBot(
  userId: string,
  botId: string,
  capability: string
): Promise<boolean> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botMandates)
      .where(
        and(
          eq(botMandates.userId, userId),
          eq(botMandates.botId, botId),
          eq(botMandates.capability, capability),
          isNull(botMandates.revokedAt)
        )
      )
      .orderBy(desc(botMandates.updatedAt))
      .limit(1);
    const row = rows[0];
    if (!row) return false;
    return !(row.expiresAt && row.expiresAt <= new Date());
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

/** Mandato ativo de QUALQUER bot (PR-4), não só o Bot Loja. */
export async function getActiveMandateForBot(
  userId: string,
  botId: string,
  capability: string
): Promise<BotMandateListing> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botMandates)
      .where(
        and(
          eq(botMandates.userId, userId),
          eq(botMandates.botId, botId),
          eq(botMandates.capability, capability),
          isNull(botMandates.revokedAt)
        )
      )
      .orderBy(desc(botMandates.updatedAt))
      .limit(1);
    return { tableExists: true, mandate: rows[0] ? toBotMandateRecord(rows[0]) : null };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, mandate: null };
    throw error;
  }
}

/** Concede/atualiza o escopo de login assistido de um bot (origem+conta). */
export async function upsertAssistedLoginMandate(
  userId: string,
  botId: string,
  constraints: AssistedLoginConstraints
): Promise<UpsertBotMandateResult> {
  const normalized = parseAssistedLoginConstraints(constraints);
  try {
    const db = getDb();
    const existing = await db
      .select()
      .from(botMandates)
      .where(
        and(
          eq(botMandates.userId, userId),
          eq(botMandates.botId, botId),
          eq(botMandates.capability, ASSISTED_LOGIN_CAPABILITY),
          isNull(botMandates.revokedAt)
        )
      )
      .limit(1);
    if (existing[0]) {
      const updated = await db
        .update(botMandates)
        .set({ constraints: normalized, updatedAt: new Date() })
        .where(eq(botMandates.id, existing[0].id))
        .returning();
      return { ok: true, mandate: toBotMandateRecord(updated[0]) };
    }
    const inserted = await db
      .insert(botMandates)
      .values({
        userId,
        botId,
        capability: ASSISTED_LOGIN_CAPABILITY,
        constraints: normalized,
        grantedBy: "jadiel",
      })
      .returning();
    return { ok: true, mandate: toBotMandateRecord(inserted[0]) };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message: "Mandatos ainda não ativados neste servidor.",
      };
    }
    throw error;
  }
}

/** Revoga o mandato de login assistido do bot (histórico fica). */
export async function revokeAssistedLoginMandate(
  userId: string,
  botId: string
): Promise<boolean> {
  try {
    const db = getDb();
    const updated = await db
      .update(botMandates)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(botMandates.userId, userId),
          eq(botMandates.botId, botId),
          eq(botMandates.capability, ASSISTED_LOGIN_CAPABILITY),
          isNull(botMandates.revokedAt)
        )
      )
      .returning({ id: botMandates.id });
    return updated.length > 0;
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

/**
 * PR-4: o mandato do bot cobre ESTA origem+conta? Fail-closed:
 * tabela ausente, mandato revogado/expirado, origem ou conta fora
 * do escopo concedido → false (o card pergunta de novo).
 */
export async function assistedLoginMandateCovers(input: {
  userId: string;
  botId: string;
  pageUrl: string;
  credentialId: string | null;
  accountHash: string | null;
}): Promise<boolean> {
  const listing = await getActiveMandateForBot(
    input.userId,
    input.botId,
    ASSISTED_LOGIN_CAPABILITY
  ).catch(() => ({ tableExists: false, mandate: null }) as BotMandateListing);
  return evaluateAssistedLoginMandate({
    mandate: listing.mandate,
    pageUrl: input.pageUrl,
    credentialId: input.credentialId,
    accountHash: input.accountHash,
  });
}
