/**
 * M2 (caminho gratuito) — estado durável da sessão de navegador.
 *
 * Problema (provado): o perfil do navegador do worker vive só no disco do
 * runner (`PLUTAO_BROWSER_PROFILE_DIR` sob $RUNNER_TEMP). Cada execução do
 * GitHub Actions nasce com perfil FRESCO — cookies/login NÃO sobrevivem
 * entre rodadas. O bot perde a sessão (ex.: afiliado Shopee) a cada rodada.
 *
 * Decisão: persistir o `storageState` do Playwright (cookies + localStorage)
 * no Neon (`browser_session_states`, migration 0046), CIFRADO com AES-256-GCM.
 * A chave é dedicada (`PLUTAO_BROWSER_STATE_SECRET`, com fallback para a
 * cadeia de segredos de conectores) — separada de propósito: girar o segredo
 * do estado do navegador NÃO pode quebrar os tokens de conectores já cifrados
 * (e vice-versa); por isso NÃO se reutiliza `encryptToken` de
 * `lib/connectors/crypto.ts`, que tem sua própria cadeia fixa.
 *
 * Segurança (visão, seção 7 — segredos nunca em texto claro fora do cofre):
 *  - sem chave (nenhuma das variáveis com ≥16 caracteres), salvar RECUSA
 *    com `BROWSER_STATE_ENCRYPTION_UNAVAILABLE` — cookies NUNCA vão em texto
 *    claro para o banco (fail-closed, código visível, nunca silencioso);
 *  - a linha NUNCA é servida por rota de usuário: só código do servidor no
 *    worker lê/escreve (a rota do Bot Loja é autenticada por CRON_SECRET);
 *  - o `scope` é a chave lógica do dono do estado — `store` (Bot Loja) na
 *    primeira fatia; `bot:<uuid>` quando sessões de bot usarem o mecanismo.
 *    Não há `user_id` na tabela porque a rota do Bot Loja não tem usuário —
 *    o isolamento é pelo segredo do worker, não por usuário (documentado).
 *  - descriptografia que falha (chave girada, dado corrompido) é
 *    `BROWSER_STATE_CORRUPT` — o chamador segue com navegador fresco e
 *    registra o código; nada é inventado como "logado".
 *
 * Limites honestos: o `storageState` cobre cookies + localStorage — NÃO cobre
 * IndexedDB nem o perfil inteiro do Chromium. Login que depende só de
 * IndexedDB não sobrevive por este mecanismo. Teto de 512 KB por estado.
 */
import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { browserSessionStates } from "@plutao/db";
import { getDb } from "@/lib/db";

/**
 * Forma do `storageState` do Playwright (o pacote não exporta o tipo
 * `BrowserStorageState`, então o formato é definido aqui e validado por
 * `isValidBrowserStorageState`). Campos além de name/value/domain/path são
 * opcionais — o mínimo que um cookie precisa para ser restaurado.
 */
export type BrowserStorageState = {
  cookies: Array<{
    name: string;
    value: string;
    domain: string;
    path: string;
    expires?: number;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: "Strict" | "Lax" | "None";
  }>;
  origins: Array<{
    origin: string;
    localStorage: Array<{ name: string; value: string }>;
  }>;
};

const ALGO = "aes-256-gcm";
const FORMAT_VERSION = "v1";

/** Teto do JSON do storageState por escopo (cookies de login são poucos KB). */
export const MAX_BROWSER_STATE_BYTES = 512 * 1024;

/**
 * Escopos conhecidos. `store` é o Bot Loja (rota autenticada por CRON_SECRET,
 * sem usuário). `bot:<uuid>` é o formato futuro para sessões de bot.
 */
export const BROWSER_SESSION_SCOPE_STORE = "store";

export type BrowserSessionStateErrorCode =
  | "BROWSER_STATE_ENCRYPTION_UNAVAILABLE"
  | "BROWSER_STATE_INVALID"
  | "BROWSER_STATE_TOO_LARGE"
  | "BROWSER_STATE_CORRUPT"
  | "BROWSER_STATE_SCOPE_INVALID";

export class BrowserSessionStateError extends Error {
  readonly code: BrowserSessionStateErrorCode;

  constructor(code: BrowserSessionStateErrorCode, message: string) {
    super(message);
    this.name = "BrowserSessionStateError";
    this.code = code;
  }
}

function getBrowserStateKey(): Buffer {
  const secret =
    process.env.PLUTAO_BROWSER_STATE_SECRET ||
    process.env.CONNECTOR_TOKEN_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.AUTH_SECRET ||
    "";
  if (!secret || secret.length < 16) {
    throw new BrowserSessionStateError(
      "BROWSER_STATE_ENCRYPTION_UNAVAILABLE",
      "PLUTAO_BROWSER_STATE_SECRET (ou CONNECTOR_TOKEN_SECRET/SESSION_SECRET/AUTH_SECRET) com pelo menos 16 caracteres é obrigatório para persistir o estado do navegador"
    );
  }
  return createHash("sha256").update(secret).digest();
}

/** Formato: v1:iv_b64:tag_b64:ciphertext_b64 (a versão permite girar o formato). */
export function encryptBrowserState(plain: string): string {
  const key = getBrowserStateKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${FORMAT_VERSION}:${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`;
}

export function decryptBrowserState(blob: string): string {
  const key = getBrowserStateKey();
  const parts = blob.split(":");
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new BrowserSessionStateError(
      "BROWSER_STATE_CORRUPT",
      "estado de sessão do navegador em formato inválido"
    );
  }
  const [, ivB64, tagB64, dataB64] = parts;
  try {
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    const data = Buffer.from(dataB64, "base64url");
    const decipher = createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    throw new BrowserSessionStateError(
      "BROWSER_STATE_CORRUPT",
      "estado de sessão do navegador ilegível (chave alterada ou dado corrompido)"
    );
  }
}

export function canPersistBrowserState(): boolean {
  try {
    getBrowserStateKey();
    return true;
  } catch {
    return false;
  }
}

function assertValidScope(scope: string): void {
  if (
    typeof scope !== "string" ||
    scope.length === 0 ||
    scope.length > 128 ||
    /\s/.test(scope)
  ) {
    throw new BrowserSessionStateError(
      "BROWSER_STATE_SCOPE_INVALID",
      "escopo do estado do navegador inválido (string sem espaços, até 128 caracteres)"
    );
  }
}

/** Puro: valida a forma do `storageState` do Playwright antes de persistir. */
export function isValidBrowserStorageState(value: unknown): value is BrowserStorageState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.cookies) || !Array.isArray(record.origins)) return false;
  for (const cookie of record.cookies as unknown[]) {
    if (!cookie || typeof cookie !== "object") return false;
    const c = cookie as Record<string, unknown>;
    if (
      typeof c.name !== "string" ||
      typeof c.value !== "string" ||
      typeof c.domain !== "string" ||
      typeof c.path !== "string"
    ) {
      return false;
    }
  }
  for (const origin of record.origins as unknown[]) {
    if (!origin || typeof origin !== "object") return false;
    const o = origin as Record<string, unknown>;
    if (typeof o.origin !== "string" || !Array.isArray(o.localStorage)) return false;
    for (const item of o.localStorage as unknown[]) {
      if (!item || typeof item !== "object") return false;
      const it = item as Record<string, unknown>;
      if (typeof it.name !== "string" || typeof it.value !== "string") return false;
    }
  }
  return true;
}

/**
 * Salva (upsert por escopo) o estado da sessão. Lança
 * `BrowserSessionStateError` em: escopo inválido, forma inválida, tamanho
 * acima do teto, cifragem indisponível ou erro de banco.
 */
export async function saveBrowserSessionState(scope: string, state: unknown): Promise<void> {
  assertValidScope(scope);
  if (!isValidBrowserStorageState(state)) {
    throw new BrowserSessionStateError(
      "BROWSER_STATE_INVALID",
      "storageState do navegador em forma inválida (esperado { cookies: [], origins: [] })"
    );
  }
  const json = JSON.stringify(state);
  if (Buffer.byteLength(json, "utf8") > MAX_BROWSER_STATE_BYTES) {
    throw new BrowserSessionStateError(
      "BROWSER_STATE_TOO_LARGE",
      `estado de sessão do navegador acima do teto de ${MAX_BROWSER_STATE_BYTES} bytes`
    );
  }
  const encrypted = encryptBrowserState(json);
  const db = getDb();
  await db
    .insert(browserSessionStates)
    .values({
      scope,
      storageStateEncrypted: encrypted,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: browserSessionStates.scope,
      set: { storageStateEncrypted: encrypted, updatedAt: new Date() },
    });
}

/**
 * Carrega o estado da sessão do escopo, ou null quando nunca foi salvo.
 * Lança `BrowserSessionStateError` (`BROWSER_STATE_CORRUPT`) quando a linha
 * existe mas não decifra ou não valida — o chamador segue com navegador
 * fresco e registra o código; nunca finge que restaurou.
 */
export async function loadBrowserSessionState(scope: string): Promise<BrowserStorageState | null> {
  assertValidScope(scope);
  const db = getDb();
  const rows = await db
    .select()
    .from(browserSessionStates)
    .where(eq(browserSessionStates.scope, scope));
  const row = rows[0];
  if (!row) return null;
  const json = decryptBrowserState(row.storageStateEncrypted);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new BrowserSessionStateError(
      "BROWSER_STATE_CORRUPT",
      "estado de sessão do navegador ilegível (JSON inválido após decifrar)"
    );
  }
  if (!isValidBrowserStorageState(parsed)) {
    throw new BrowserSessionStateError(
      "BROWSER_STATE_CORRUPT",
      "estado de sessão do navegador ilegível (forma inválida após decifrar)"
    );
  }
  return parsed;
}

/** Remove o estado salvo do escopo (escape hatch para login obsoleto). */
export async function clearBrowserSessionState(scope: string): Promise<boolean> {
  assertValidScope(scope);
  const db = getDb();
  const deleted = await db
    .delete(browserSessionStates)
    .where(eq(browserSessionStates.scope, scope))
    .returning({ scope: browserSessionStates.scope });
  return deleted.length > 0;
}
