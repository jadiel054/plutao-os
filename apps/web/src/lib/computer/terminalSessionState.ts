/**
 * M2 (caminho gratuito) — estado durável da sessão de terminal.
 *
 * Problema (auditado em `apps/web/docs/M2_PERSISTENT_COMPUTER_FREE.md` §1):
 * a tool `process` executa comandos reais, mas ESQUECE tudo entre execuções
 * — o cwd volta para a raiz do workspace, não há histórico de comandos nem
 * variáveis de ambiente da sessão. Cada execução do GitHub Actions (ou do
 * serverless) nasce com terminal FRESCO. Uma tarefa de vários passos (criar
 * pasta, rodar o build dentro dela, checar a saída do passo anterior) não
 * tem continuidade.
 *
 * Decisão: persistir o estado da sessão de terminal no Neon
 * (`terminal_sessions`, migration 0047), CIFRADO com AES-256-GCM — o mesmo
 * mecanismo da sessão de navegador (migration 0046). O estado é: cwd
 * relativo à sandbox + env da sessão (só variáveis definidas pelo agente) +
 * histórico dos últimos comandos (cmd, args, exit code, saída truncada).
 *
 * Segurança (visão, seção 7 — segredos nunca em texto claro fora do cofre):
 *  - a saída de um comando pode conter segredos (ex.: `cat` de um arquivo
 *    com token), por isso o estado é CIFRADO — sem chave, salvar RECUSA com
 *    `TERMINAL_STATE_ENCRYPTION_UNAVAILABLE`, nunca vai em texto claro;
 *  - a chave é `PLUTAO_TERMINAL_STATE_SECRET` (dedicada), com fallback para
 *    `PLUTAO_BROWSER_STATE_SECRET` e a cadeia de segredos de conectores:
 *    quem já criou o segredo do navegador (ativação da #238) já tem
 *    persistência de terminal sem criar outro segredo; um segredo dedicado
 *    continua disponível para girar a chave do terminal sem tocar na do
 *    navegador — por isso NÃO se reutiliza `encryptToken` de
 *    `lib/connectors/crypto.ts`, que tem sua própria cadeia fixa;
 *  - a linha NUNCA é servida por rota de usuário: só a tool `process`, no
 *    worker, lê/escreve;
 *  - o `scope` é a chave lógica do dono do estado — `store` (Bot Loja) na
 *    segunda fatia; `bot:<uuid>` / `mission:<uuid>` quando sessões de bot ou
 *    missão usarem o mecanismo. Não há `user_id` na tabela porque a sessão
 *    de terminal do worker não tem usuário — o isolamento é pelo segredo do
 *    worker, não por usuário (documentado);
 *  - o env da sessão é definido PELO AGENTE (a missão que usa a tool), nunca
 *    por segredos do servidor: o filho nasce com env limpo (`buildChildEnv`)
 *    + env da sessão; nada de `process.env` do servidor é propagado;
 *  - descriptografia que falha (chave girada, dado corrompido) é
 *    `TERMINAL_STATE_CORRUPT` — o chamador segue com terminal fresco e
 *    registra o código; nada é inventado como "sessão restaurada".
 *
 * Limites honestos: NÃO há shell persistente — cada comando ainda é um
 * processo novo (o runner morre em ≤50 min/job e o serverless não tem
 * processo durável). O que sobrevive é o CONTEXTO (cwd + env + histórico),
 * recriado a cada execução. Não há `cd` (shell não é invocado): o cwd muda
 * pelo campo `cwd` da tool, e é esse valor que persiste.
 * Tetos: 50 entradas de histórico, 4 KB de saída por entrada, 256 KB por
 * estado, 64 variáveis de env.
 */
import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { terminalSessions } from "@plutao/db";
import { getDb } from "@/lib/db";

/** Uma entrada do histórico da sessão (saída já truncada ao salvar). */
export type TerminalHistoryEntry = {
  cmd: string;
  args: string[];
  exitCode: number | null;
  output: string;
  at: string;
};

/** Forma do estado da sessão de terminal persistido (cifrado) no Neon. */
export type TerminalSessionState = {
  cwd: string;
  env: Record<string, string>;
  history: TerminalHistoryEntry[];
};

const ALGO = "aes-256-gcm";
const FORMAT_VERSION = "v1";

/** Teto do JSON do estado por escopo (histórico é resumo, não log completo). */
export const MAX_TERMINAL_STATE_BYTES = 256 * 1024;
/** Últimos N comandos guardados por escopo. */
export const MAX_TERMINAL_HISTORY_ENTRIES = 50;
/** Saída guardada por entrada de histórico (o resto é descartado). */
export const MAX_TERMINAL_HISTORY_OUTPUT_CHARS = 4096;
/** Variáveis de env por sessão. */
export const MAX_TERMINAL_ENV_VARS = 64;
/** Valor de uma variável de env. */
export const MAX_TERMINAL_ENV_VALUE_CHARS = 4096;

/** Chaves de env aceitas: maiúsculas, dígitos e `_`, começando por letra/`_`. */
const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]*$/;

/**
 * Escopos conhecidos. `store` é o Bot Loja na segunda fatia; `bot:<uuid>` e
 * `mission:<uuid>` são os formatos futuros para sessões de bot e de missão.
 */
export const TERMINAL_SESSION_SCOPE_STORE = "store";

export type TerminalSessionStateErrorCode =
  | "TERMINAL_STATE_ENCRYPTION_UNAVAILABLE"
  | "TERMINAL_STATE_INVALID"
  | "TERMINAL_STATE_TOO_LARGE"
  | "TERMINAL_STATE_CORRUPT"
  | "TERMINAL_STATE_SCOPE_INVALID";

export class TerminalSessionStateError extends Error {
  readonly code: TerminalSessionStateErrorCode;

  constructor(code: TerminalSessionStateErrorCode, message: string) {
    super(message);
    this.name = "TerminalSessionStateError";
    this.code = code;
  }
}

function getTerminalStateKey(): Buffer {
  const secret =
    process.env.PLUTAO_TERMINAL_STATE_SECRET ||
    process.env.PLUTAO_BROWSER_STATE_SECRET ||
    process.env.CONNECTOR_TOKEN_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.AUTH_SECRET ||
    "";
  if (!secret || secret.length < 16) {
    throw new TerminalSessionStateError(
      "TERMINAL_STATE_ENCRYPTION_UNAVAILABLE",
      "PLUTAO_TERMINAL_STATE_SECRET (ou PLUTAO_BROWSER_STATE_SECRET/CONNECTOR_TOKEN_SECRET/SESSION_SECRET/AUTH_SECRET) com pelo menos 16 caracteres é obrigatório para persistir o estado do terminal"
    );
  }
  return createHash("sha256").update(secret).digest();
}

/** Formato: v1:iv_b64:tag_b64:ciphertext_b64 (a versão permite girar o formato). */
export function encryptTerminalState(plain: string): string {
  const key = getTerminalStateKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${FORMAT_VERSION}:${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`;
}

export function decryptTerminalState(blob: string): string {
  const key = getTerminalStateKey();
  const parts = blob.split(":");
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new TerminalSessionStateError(
      "TERMINAL_STATE_CORRUPT",
      "estado de sessão do terminal em formato inválido"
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
    throw new TerminalSessionStateError(
      "TERMINAL_STATE_CORRUPT",
      "estado de sessão do terminal ilegível (chave alterada ou dado corrompido)"
    );
  }
}

export function canPersistTerminalState(): boolean {
  try {
    getTerminalStateKey();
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
    throw new TerminalSessionStateError(
      "TERMINAL_STATE_SCOPE_INVALID",
      "escopo do estado do terminal inválido (string sem espaços, até 128 caracteres)"
    );
  }
}

/**
 * Puro: o cwd é relativo à sandbox (sem `/` inicial, sem `..`, sem NUL).
 * O mesmo critério de `resolveSandboxPath` — um cwd fora da sandbox nunca é
 * persistido, nem por engano.
 */
export function isValidTerminalCwd(cwd: unknown): cwd is string {
  if (typeof cwd !== "string") return false;
  if (cwd.length === 0 || cwd.length > 512) return false;
  if (cwd.includes("\0") || cwd.startsWith("/") || cwd.startsWith("\\")) return false;
  const parts = cwd.split(/[\\/]/);
  if (parts.some((p) => p === "..")) return false;
  return true;
}

/** Puro: valida o env da sessão (chaves no formato de variável, tetos). */
export function isValidTerminalEnv(env: unknown): env is Record<string, string> {
  if (!env || typeof env !== "object" || Array.isArray(env)) return false;
  const entries = Object.entries(env as Record<string, unknown>);
  if (entries.length > MAX_TERMINAL_ENV_VARS) return false;
  for (const [key, value] of entries) {
    if (!ENV_KEY_RE.test(key)) return false;
    if (typeof value !== "string" || value.length > MAX_TERMINAL_ENV_VALUE_CHARS) return false;
  }
  return true;
}

/** Puro: valida a forma do estado da sessão de terminal antes de persistir. */
export function isValidTerminalSessionState(value: unknown): value is TerminalSessionState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (!isValidTerminalCwd(record.cwd)) return false;
  if (!isValidTerminalEnv(record.env)) return false;
  if (!Array.isArray(record.history)) return false;
  if (record.history.length > MAX_TERMINAL_HISTORY_ENTRIES) return false;
  for (const entry of record.history as unknown[]) {
    if (!entry || typeof entry !== "object") return false;
    const e = entry as Record<string, unknown>;
    if (typeof e.cmd !== "string" || e.cmd.length === 0) return false;
    if (!Array.isArray(e.args) || !e.args.every((a) => typeof a === "string")) return false;
    if (e.exitCode !== null && typeof e.exitCode !== "number") return false;
    if (typeof e.output !== "string" || e.output.length > MAX_TERMINAL_HISTORY_OUTPUT_CHARS) return false;
    if (typeof e.at !== "string" || Number.isNaN(Date.parse(e.at))) return false;
  }
  return true;
}

/** Estado vazio: raiz do workspace, sem env, sem histórico. */
export function emptyTerminalSessionState(): TerminalSessionState {
  return { cwd: ".", env: {}, history: [] };
}

/**
 * Puro: devolve um novo estado com a entrada anexada ao histórico (saída
 * truncada ao teto, histórico podado aos últimos N). Não altera o original.
 */
export function appendTerminalHistory(
  state: TerminalSessionState,
  entry: Omit<TerminalHistoryEntry, "at"> & { at?: string }
): TerminalSessionState {
  const next: TerminalHistoryEntry = {
    cmd: entry.cmd,
    args: [...entry.args],
    exitCode: entry.exitCode,
    output: entry.output.slice(0, MAX_TERMINAL_HISTORY_OUTPUT_CHARS),
    at: entry.at ?? new Date().toISOString(),
  };
  const history = [...state.history, next].slice(-MAX_TERMINAL_HISTORY_ENTRIES);
  return { cwd: state.cwd, env: { ...state.env }, history };
}

/**
 * Salva (upsert por escopo) o estado da sessão. Lança
 * `TerminalSessionStateError` em: escopo inválido, forma inválida, tamanho
 * acima do teto, cifragem indisponível ou erro de banco.
 */
export async function saveTerminalSessionState(scope: string, state: unknown): Promise<void> {
  assertValidScope(scope);
  if (!isValidTerminalSessionState(state)) {
    throw new TerminalSessionStateError(
      "TERMINAL_STATE_INVALID",
      "estado de sessão do terminal em forma inválida (esperado { cwd, env, history })"
    );
  }
  const json = JSON.stringify(state);
  if (Buffer.byteLength(json, "utf8") > MAX_TERMINAL_STATE_BYTES) {
    throw new TerminalSessionStateError(
      "TERMINAL_STATE_TOO_LARGE",
      `estado de sessão do terminal acima do teto de ${MAX_TERMINAL_STATE_BYTES} bytes`
    );
  }
  const encrypted = encryptTerminalState(json);
  const db = getDb();
  await db
    .insert(terminalSessions)
    .values({
      scope,
      stateEncrypted: encrypted,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: terminalSessions.scope,
      set: { stateEncrypted: encrypted, updatedAt: new Date() },
    });
}

/**
 * Carrega o estado da sessão do escopo, ou null quando nunca foi salvo.
 * Lança `TerminalSessionStateError` (`TERMINAL_STATE_CORRUPT`) quando a linha
 * existe mas não decifra ou não valida — o chamador segue com terminal
 * fresco e registra o código; nunca finge que restaurou.
 */
export async function loadTerminalSessionState(scope: string): Promise<TerminalSessionState | null> {
  assertValidScope(scope);
  const db = getDb();
  const rows = await db
    .select()
    .from(terminalSessions)
    .where(eq(terminalSessions.scope, scope));
  const row = rows[0];
  if (!row) return null;
  const json = decryptTerminalState(row.stateEncrypted);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new TerminalSessionStateError(
      "TERMINAL_STATE_CORRUPT",
      "estado de sessão do terminal ilegível (JSON inválido após decifrar)"
    );
  }
  if (!isValidTerminalSessionState(parsed)) {
    throw new TerminalSessionStateError(
      "TERMINAL_STATE_CORRUPT",
      "estado de sessão do terminal ilegível (forma inválida após decifrar)"
    );
  }
  return parsed;
}

/** Remove o estado salvo do escopo (escape hatch para sessão obsoleta). */
export async function clearTerminalSessionState(scope: string): Promise<boolean> {
  assertValidScope(scope);
  const db = getDb();
  const deleted = await db
    .delete(terminalSessions)
    .where(eq(terminalSessions.scope, scope))
    .returning({ scope: terminalSessions.scope });
  return deleted.length > 0;
}
