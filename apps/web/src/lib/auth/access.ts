import { eq } from "drizzle-orm";
import { accessAllowlist, accessRequests } from "@plutao/db";
import { getDb } from "@/lib/db";

/**
 * Allowlist de acesso — fail-closed.
 *
 * Só entra quem está liberado: os dois e-mails seed abaixo (constante, para
 * nunca trancar o dono se a tabela ainda não existir) ou um e-mail presente
 * em `access_allowlist`. Qualquer erro de consulta (tabela ausente, banco
 * fora) nega quem não é seed — nunca libera por acidente.
 *
 * Quem tenta entrar sem liberação vira um pedido em `access_requests`
 * (best-effort), para ser avisado por e-mail quando o acesso for liberado.
 */

export const ACCESS_NOT_ALLOWED_CODE = "ACCESS_NOT_ALLOWED";

export const ACCESS_NOT_ALLOWED_MESSAGE =
  "Seu acesso ainda não foi liberado. Você será notificado por e-mail quando liberarmos.";

/** Sempre permitidos, mesmo sem a tabela `access_allowlist` existir. */
export const SEED_ALLOWED_EMAILS = [
  "jadielalves54@gmail.com",
  "edilurdemaria8@gmail.com",
] as const;

const SEED_ALLOWED = new Set<string>(SEED_ALLOWED_EMAILS);

export function normalizeEmail(email: string | null | undefined): string {
  return String(email ?? "").trim().toLowerCase();
}

export function isSeedAllowedEmail(email: string | null | undefined): boolean {
  return SEED_ALLOWED.has(normalizeEmail(email));
}

export async function isEmailAllowed(
  email: string | null | undefined
): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  if (SEED_ALLOWED.has(normalized)) return true;
  try {
    const db = getDb();
    const rows = await db
      .select({ email: accessAllowlist.email })
      .from(accessAllowlist)
      .where(eq(accessAllowlist.email, normalized))
      .limit(1);
    return rows.length > 0;
  } catch {
    // Fail-closed: tabela ausente ou banco fora nega quem não é seed.
    return false;
  }
}

export type AccessRequestSource =
  | "register"
  | "login"
  | "email-code"
  | "magic-link"
  | "google"
  | "github"
  | "mobile"
  | "password";

/**
 * Registra (ou atualiza) o pedido de acesso de um e-mail não liberado.
 * Best-effort: nunca lança — falhar aqui não muda a resposta ao usuário.
 */
export async function recordAccessRequest(opts: {
  email: string | null | undefined;
  source?: AccessRequestSource | string | null;
  name?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<boolean> {
  const email = normalizeEmail(opts.email);
  if (!email || !email.includes("@")) return false;
  if (SEED_ALLOWED.has(email)) return false;
  try {
    const db = getDb();
    const now = new Date();
    await db
      .insert(accessRequests)
      .values({
        email,
        name: opts.name?.trim() || null,
        source: opts.source ?? null,
        ip: opts.ip ?? null,
        userAgent: opts.userAgent ?? null,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: accessRequests.email,
        set: {
          ...(opts.name?.trim() ? { name: opts.name.trim() } : {}),
          source: opts.source ?? null,
          ip: opts.ip ?? null,
          userAgent: opts.userAgent ?? null,
          status: "pending",
          updatedAt: now,
        },
      });
    return true;
  } catch {
    // Tabela ausente/banco fora: o pedido se perde, a negação continua.
    return false;
  }
}
