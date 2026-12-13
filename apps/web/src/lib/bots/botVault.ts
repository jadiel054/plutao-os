/**
 * Cofre de credenciais do bot (F4 do executor, servidor).
 *
 * Formato final, sem retrabalho: o Jadiel adiciona manualmente na aba
 * Cofre do espaço do bot (ou, no futuro, assume o controle num login e
 * o agente salva cifrado — mesmo formato de linha). O segredo é
 * cifrado com AES-256-GCM reusando `lib/connectors/crypto.ts` — mesma
 * chave de ambiente dos tokens de conectores, de propósito: nenhum
 * segredo de ambiente novo nesta fatia, e o modelo de confiança é o
 * mesmo já aceito para os conectores (protege contra vazamento só do
 * banco e exposição casual; não contra comprometimento total do
 * servidor).
 *
 * Regras que este módulo garante:
 *  - O DTO de listagem NUNCA contém o segredo (nem cifrado) nem o
 *    usuário inteiro (só mascarado).
 *  - `getBotCredentialSecretForUse` é o ÚNICO caminho de leitura do
 *    valor: decifra no servidor, no momento do uso, marca
 *    `last_used_at` e devolve para o executor — nunca para rota de
 *    leitura, log ou contexto de modelo.
 *  - Uma credencial ativa por (usuário, bot, purpose) fora do
 *    genérico: salvar de novo rotaciona a mesma linha.
 *  - Sem a tabela (migration 0051 não aplicada): leitura devolve
 *    `tableExists: false`, escrita devolve erro tipado — nada quebra.
 */
import { and, desc, eq } from "drizzle-orm";
import { botCredentials } from "@plutao/db";
import { getDb } from "@/lib/db";
import { canEncryptTokens, decryptToken, encryptToken } from "@/lib/connectors/crypto";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import {
  BOT_CREDENTIAL_PURPOSES,
  maskUsername,
  type BotCredentialInput,
  type BotCredentialPurpose,
  type BotCredentialRecord,
  type BotVaultPayload,
} from "./botVaultView";
import { getOrCreateStoreBotAgent } from "./storeChat";

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?bot_credentials"? does not exist/i.test(text);
}

type BotCredentialRow = typeof botCredentials.$inferSelect;

function normalizePurpose(value: string): BotCredentialPurpose {
  return (BOT_CREDENTIAL_PURPOSES as readonly string[]).includes(value)
    ? (value as BotCredentialPurpose)
    : "generic";
}

/** DTO público: sem segredo, sem usuário inteiro. Exportado p/ teste. */
export function toBotCredentialRecord(row: BotCredentialRow): BotCredentialRecord {
  const metadata =
    row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    site: row.site,
    label: row.label,
    usernameMasked: row.usernameMasked,
    purpose: normalizePurpose(row.purpose),
    metadata,
    lastUsedAt: row.lastUsedAt instanceof Date ? row.lastUsedAt.toISOString() : row.lastUsedAt,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

export async function listBotCredentials(userId: string): Promise<BotVaultPayload> {
  const bot = await getOrCreateStoreBotAgent(userId);
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botCredentials)
      .where(and(eq(botCredentials.userId, userId), eq(botCredentials.botId, bot.id)))
      .orderBy(desc(botCredentials.createdAt));
    return { tableExists: true, credentials: rows.map(toBotCredentialRecord) };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, credentials: [] };
    throw error;
  }
}

export type SaveBotCredentialResult =
  | { ok: true; credential: BotCredentialRecord; rotated: boolean }
  | { ok: false; code: "TABLE_MISSING" | "ENCRYPTION_UNAVAILABLE"; message: string };

/**
 * Salva (ou rotaciona) uma credencial do Bot Loja. O segredo entra em
 * claro só nesta chamada e sai cifrado para o banco; a resposta é o
 * DTO mascarado.
 */
export async function saveBotCredential(
  userId: string,
  input: BotCredentialInput
): Promise<SaveBotCredentialResult> {
  if (!canEncryptTokens()) {
    return {
      ok: false,
      code: "ENCRYPTION_UNAVAILABLE",
      message:
        "Cifra indisponível no servidor (segredo de ambiente ausente). Nada foi salvo.",
    };
  }
  const bot = await getOrCreateStoreBotAgent(userId);
  const secretEncrypted = encryptToken(input.secret);
  const values = {
    userId,
    botId: bot.id,
    site: input.site,
    label: input.label,
    usernameMasked: maskUsername(input.username),
    purpose: input.purpose,
    secretEncrypted,
    metadata: input.metadata,
    updatedAt: new Date(),
  };
  try {
    const db = getDb();
    if (input.purpose !== "generic") {
      const existing = await db
        .select()
        .from(botCredentials)
        .where(
          and(
            eq(botCredentials.userId, userId),
            eq(botCredentials.botId, bot.id),
            eq(botCredentials.purpose, input.purpose)
          )
        )
        .limit(1);
      if (existing[0]) {
        const updated = await db
          .update(botCredentials)
          .set(values)
          .where(eq(botCredentials.id, existing[0].id))
          .returning();
        return { ok: true, credential: toBotCredentialRecord(updated[0]), rotated: true };
      }
    }
    const inserted = await db.insert(botCredentials).values(values).returning();
    return { ok: true, credential: toBotCredentialRecord(inserted[0]), rotated: false };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message: "Cofre ainda não ativado (migration 0051 aguardando aplicação).",
      };
    }
    throw error;
  }
}

export async function deleteBotCredential(
  userId: string,
  credentialId: string
): Promise<boolean> {
  const bot = await getOrCreateStoreBotAgent(userId);
  try {
    const db = getDb();
    const deleted = await db
      .delete(botCredentials)
      .where(
        and(
          eq(botCredentials.id, credentialId),
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, bot.id)
        )
      )
      .returning({ id: botCredentials.id });
    return deleted.length > 0;
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

export type BotCredentialForUse = {
  id: string;
  purpose: BotCredentialPurpose;
  metadata: Record<string, unknown>;
  /** Valor decifrado — só para o executor, no momento do uso. */
  secret: string;
};

/**
 * ÚNICO caminho de leitura do segredo: busca por finalidade, decifra
 * no servidor e marca o último uso. Retorna null quando não há
 * credencial (ou a tabela ainda não existe) — o chamador explica o
 * estado no painel em vez de falhar em silêncio.
 */
export async function getBotCredentialSecretForUse(
  userId: string,
  purpose: BotCredentialPurpose
): Promise<BotCredentialForUse | null> {
  const bot = await getOrCreateStoreBotAgent(userId);
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botCredentials)
      .where(
        and(
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, bot.id),
          eq(botCredentials.purpose, purpose)
        )
      )
      .orderBy(desc(botCredentials.updatedAt))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const secret = decryptToken(row.secretEncrypted);
    await db
      .update(botCredentials)
      .set({ lastUsedAt: new Date() })
      .where(eq(botCredentials.id, row.id));
    const metadata =
      row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {};
    return {
      id: row.id,
      purpose: normalizePurpose(row.purpose),
      metadata,
      secret,
    };
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

/** Existe credencial para a finalidade? (sem decifrar nada) */
export async function hasBotCredential(
  userId: string,
  purpose: BotCredentialPurpose
): Promise<boolean> {
  const bot = await getOrCreateStoreBotAgent(userId);
  try {
    const db = getDb();
    const rows = await db
      .select({ id: botCredentials.id })
      .from(botCredentials)
      .where(
        and(
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, bot.id),
          eq(botCredentials.purpose, purpose)
        )
      )
      .limit(1);
    return rows.length > 0;
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}
