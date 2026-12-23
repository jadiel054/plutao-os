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
import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { botCredentials } from "@plutao/db";
import { getDb } from "@/lib/db";
import { canEncryptTokens, decryptToken, encryptToken } from "@/lib/connectors/crypto";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import {
  BOT_CREDENTIAL_PURPOSES,
  maskUsername,
  normalizeSiteOrigin,
  type BotCredentialInput,
  type BotCredentialPurpose,
  type BotCredentialRecord,
  type BotVaultPayload,
} from "./botVaultView";
import { getOrCreateStoreBotAgent } from "./storeChat";
import { isAutomatedLoginForbiddenHost } from "@/lib/computer/loginDetect";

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

/**
 * Hash da conta do login (usuário normalizado) — identifica a conta
 * para rotação/lookup sem guardar o usuário em claro fora do payload
 * cifrado. Nunca vai no DTO. Exportado p/ teste.
 */
export function siteLoginAccountHash(username: string): string {
  return createHash("sha256").update(username.trim().toLowerCase()).digest("hex");
}

function rowMetadata(row: BotCredentialRow): Record<string, unknown> {
  return row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
    ? (row.metadata as Record<string, unknown>)
    : {};
}

function isSiteLoginRow(row: BotCredentialRow): boolean {
  return rowMetadata(row).kind === "site_login";
}

/** DTO público: sem segredo, sem usuário inteiro. Exportado p/ teste. */
export function toBotCredentialRecord(row: BotCredentialRow): BotCredentialRecord {
  const { accountHash: _accountHash, ...metadata } = rowMetadata(row);
  return {
    id: row.id,
    site: row.site,
    label: row.label,
    usernameMasked: row.usernameMasked,
    purpose: isSiteLoginRow(row) ? "site_login" : normalizePurpose(row.purpose),
    metadata,
    lastUsedAt: row.lastUsedAt instanceof Date ? row.lastUsedAt.toISOString() : row.lastUsedAt,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

/** Lista o cofre de QUALQUER bot do usuário (F4 fogo). DTO mascarado. */
export async function listBotCredentialsForBot(
  userId: string,
  botId: string
): Promise<BotVaultPayload> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botCredentials)
      .where(and(eq(botCredentials.userId, userId), eq(botCredentials.botId, botId)))
      .orderBy(desc(botCredentials.createdAt));
    return { tableExists: true, credentials: rows.map(toBotCredentialRecord) };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, credentials: [] };
    throw error;
  }
}

export async function listBotCredentials(userId: string): Promise<BotVaultPayload> {
  const bot = await getOrCreateStoreBotAgent(userId);
  return listBotCredentialsForBot(userId, bot.id);
}

export type SaveBotCredentialResult =
  | { ok: true; credential: BotCredentialRecord; rotated: boolean }
  | {
      ok: false;
      code: "TABLE_MISSING" | "ENCRYPTION_UNAVAILABLE" | "MANUAL_ONLY";
      message: string;
    };

/**
 * Salva (ou rotaciona) uma credencial no cofre de QUALQUER bot (F4
 * fogo). O segredo entra em claro só nesta chamada e sai cifrado; a
 * resposta é o DTO mascarado.
 *
 * Login de site: gravado como purpose "generic" + metadata.kind
 * "site_login" de propósito — o índice único de purpose (0051)
 * limitaria a UM login por bot; assim vários sites/contas coexistem
 * sem migration, e a rotação é por (origem, hash da conta).
 */
export async function saveBotCredentialForBot(
  userId: string,
  botId: string,
  input: BotCredentialInput
): Promise<SaveBotCredentialResult> {
  // Host manual_only (ex.: Mercado Livre): login é direto no navegador,
  // sem guardar senha no cofre — nem pelo card, nem pela aba Cofre.
  if (input.purpose === "site_login" && isAutomatedLoginForbiddenHost(input.site)) {
    return {
      ok: false,
      code: "MANUAL_ONLY",
      message:
        "Esta plataforma exige login manual direto no navegador — nada foi guardado no cofre.",
    };
  }
  if (!canEncryptTokens()) {
    return {
      ok: false,
      code: "ENCRYPTION_UNAVAILABLE",
      message:
        "Cifra indisponível no servidor (segredo de ambiente ausente). Nada foi salvo.",
    };
  }
  const isLogin = input.purpose === "site_login";
  const metadata = isLogin && input.username
    ? { ...input.metadata, accountHash: siteLoginAccountHash(input.username) }
    : input.metadata;
  const secretEncrypted = encryptToken(input.secret);
  const values = {
    userId,
    botId,
    site: input.site,
    label: input.label,
    usernameMasked: maskUsername(input.username),
    purpose: isLogin ? "generic" : input.purpose,
    secretEncrypted,
    metadata,
    updatedAt: new Date(),
  };
  try {
    const db = getDb();
    if (isLogin) {
      const rows = await db
        .select()
        .from(botCredentials)
        .where(
          and(
            eq(botCredentials.userId, userId),
            eq(botCredentials.botId, botId),
            eq(botCredentials.site, input.site)
          )
        );
      const existing = rows.find(
        (row) =>
          isSiteLoginRow(row) &&
          rowMetadata(row).accountHash === metadata.accountHash
      );
      if (existing) {
        const updated = await db
          .update(botCredentials)
          .set(values)
          .where(eq(botCredentials.id, existing.id))
          .returning();
        return { ok: true, credential: toBotCredentialRecord(updated[0]), rotated: true };
      }
    } else if (input.purpose !== "generic") {
      const existing = await db
        .select()
        .from(botCredentials)
        .where(
          and(
            eq(botCredentials.userId, userId),
            eq(botCredentials.botId, botId),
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

export async function saveBotCredential(
  userId: string,
  input: BotCredentialInput
): Promise<SaveBotCredentialResult> {
  const bot = await getOrCreateStoreBotAgent(userId);
  return saveBotCredentialForBot(userId, bot.id, input);
}

export async function deleteBotCredentialForBot(
  userId: string,
  botId: string,
  credentialId: string
): Promise<boolean> {
  try {
    const db = getDb();
    const deleted = await db
      .delete(botCredentials)
      .where(
        and(
          eq(botCredentials.id, credentialId),
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, botId)
        )
      )
      .returning({ id: botCredentials.id });
    return deleted.length > 0;
  } catch (error) {
    if (isMissingTableError(error)) return false;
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
export async function getBotCredentialSecretForUseForBot(
  userId: string,
  botId: string,
  purpose: BotCredentialPurpose
): Promise<BotCredentialForUse | null> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botCredentials)
      .where(
        and(
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, botId),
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
    const { accountHash: _accountHash, ...metadata } = rowMetadata(row);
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

export async function getBotCredentialSecretForUse(
  userId: string,
  purpose: BotCredentialPurpose
): Promise<BotCredentialForUse | null> {
  const bot = await getOrCreateStoreBotAgent(userId);
  return getBotCredentialSecretForUseForBot(userId, bot.id, purpose);
}

/** Existe credencial para a finalidade? (sem decifrar nada) */
export async function hasBotCredentialForBot(
  userId: string,
  botId: string,
  purpose: BotCredentialPurpose
): Promise<boolean> {
  try {
    const db = getDb();
    const rows = await db
      .select({ id: botCredentials.id })
      .from(botCredentials)
      .where(
        and(
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, botId),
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

export async function hasBotCredential(
  userId: string,
  purpose: BotCredentialPurpose
): Promise<boolean> {
  const bot = await getOrCreateStoreBotAgent(userId);
  return hasBotCredentialForBot(userId, bot.id, purpose);
}

export type BotSiteLoginForUse = {
  id: string;
  origin: string;
  label: string;
  /** Usuário decifrado — só para o executor, no momento do uso. */
  username: string;
  /** Senha decifrada — só para o executor. Null no método email/código. */
  password: string | null;
  method: "email_password" | "email_code";
};

/**
 * Lookup de login por site/conta (F4 fogo, base da F6): normaliza a
 * origem, acha a credencial do bot para aquele site (conta específica
 * quando `username` é dado; senão a mais recente) e decifra
 * usuário+senha NO SERVIDOR. O agente/modelo nunca vê o valor — quem
 * chama é o executor do navegador, que recebe só o resultado do uso
 * (referência Keeper). Null = sem login guardado para o site.
 */
export async function findBotSiteLoginForUse(
  userId: string,
  botId: string,
  siteOrUrl: string,
  username?: string | null,
  credentialId?: string | null
): Promise<BotSiteLoginForUse | null> {
  const origin = normalizeSiteOrigin(siteOrUrl);
  if (!origin) return null;
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botCredentials)
      .where(
        and(
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, botId),
          eq(botCredentials.site, origin)
        )
      )
      .orderBy(desc(botCredentials.updatedAt));
    const logins = rows.filter(isSiteLoginRow);
    const row = credentialId
      ? logins.find((r) => r.id === credentialId)
      : username
        ? logins.find((r) => rowMetadata(r).accountHash === siteLoginAccountHash(username))
        : logins.length === 1
          ? logins[0]
          : undefined;
    if (!row) return null;
    const parsed = JSON.parse(decryptToken(row.secretEncrypted)) as {
      username?: unknown;
      password?: unknown;
      method?: unknown;
    };
    const method = parsed.method === "email_code" ? "email_code" : "email_password";
    if (
      typeof parsed.username !== "string" ||
      (method === "email_password" && typeof parsed.password !== "string")
    ) {
      return null;
    }
    await db
      .update(botCredentials)
      .set({ lastUsedAt: new Date() })
      .where(eq(botCredentials.id, row.id));
    return {
      id: row.id,
      origin,
      label: row.label,
      username: parsed.username,
      password: typeof parsed.password === "string" ? parsed.password : null,
      method,
    };
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

export type BotSiteLoginPeek = {
  id: string;
  origin: string;
  label: string;
  usernameMasked: string | null;
  method: "email_password" | "email_code";
  /** Hash da conta (servidor) para casar a escolha sem decifrar. */
  accountHash: string | null;
};

/**
 * Peek do cofre para DECIDIR o login assistido: metadados mascarados,
 * sem decifrar segredo e sem marcar último uso. A decisão
 * manual/mandato/consentimento acontece sobre isto; só o caminho
 * "fill" chama findBotSiteLoginForUse e decifra.
 */
export async function peekBotSiteLogins(
  userId: string,
  botId: string,
  siteOrUrl: string
): Promise<BotSiteLoginPeek[]> {
  const origin = normalizeSiteOrigin(siteOrUrl);
  if (!origin) return [];
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botCredentials)
      .where(
        and(
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, botId),
          eq(botCredentials.site, origin)
        )
      )
      .orderBy(desc(botCredentials.updatedAt));
    return rows.filter(isSiteLoginRow).map((row) => ({
      id: row.id,
      origin,
      label: row.label,
      usernameMasked: row.usernameMasked,
      method: rowMetadata(row).method === "email_code" ? "email_code" : "email_password",
      accountHash:
        typeof rowMetadata(row).accountHash === "string"
          ? (rowMetadata(row).accountHash as string)
          : null,
    }));
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

/** Há login guardado para o site? (sem decifrar — consulta da F6) */
export async function hasBotSiteLogin(
  userId: string,
  botId: string,
  siteOrUrl: string
): Promise<boolean> {
  const origin = normalizeSiteOrigin(siteOrUrl);
  if (!origin) return false;
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botCredentials)
      .where(
        and(
          eq(botCredentials.userId, userId),
          eq(botCredentials.botId, botId),
          eq(botCredentials.site, origin)
        )
      );
    return rows.some(isSiteLoginRow);
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

/** Todos os logins de site do bot (peek mascarado) — base do mandato PR-4. */
export async function peekAllBotSiteLogins(
  userId: string,
  botId: string
): Promise<BotSiteLoginPeek[]> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(botCredentials)
      .where(and(eq(botCredentials.userId, userId), eq(botCredentials.botId, botId)))
      .orderBy(desc(botCredentials.updatedAt));
    return rows.filter(isSiteLoginRow).flatMap((row) => {
      const origin = row.site ? normalizeSiteOrigin(row.site) : null;
      if (!origin) return [];
      return [{
        id: row.id,
        origin,
        label: row.label,
        usernameMasked: row.usernameMasked,
        method: rowMetadata(row).method === "email_code" ? "email_code" as const : "email_password" as const,
        accountHash:
          typeof rowMetadata(row).accountHash === "string"
            ? (rowMetadata(row).accountHash as string)
            : null,
      }];
    });
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}
