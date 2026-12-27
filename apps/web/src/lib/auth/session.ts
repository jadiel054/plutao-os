import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { eq, and, gt, or } from "drizzle-orm";
import { sessions, users } from "@plutao/db";
import { getDb } from "@/lib/db";
import type { GuestSessionInfo } from "./guest";
import { hashStoredToken, storedTokenLookupValues } from "./tokenHash";
import { isEmailAllowed } from "./access";

/** Hash persistido na coluna `sessions.token` (nunca o token em claro). */
export function hashSessionToken(token: string): string {
  return hashStoredToken("session", token);
}

export const SESSION_COOKIE = "plutao_session";
const SESSION_DAYS = 30;

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export async function createSession(opts: {
  userId: string;
  userAgent?: string | null;
  ip?: string | null;
}): Promise<{ token: string; expiresAt: Date }> {
  const db = getDb();
  const token = generateSessionToken();
  const now = new Date();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);

  // Neon HTTP + Drizzle: do not rely on ORM defaultNow() for NOT NULL columns.
  await db.insert(sessions).values({
    userId: opts.userId,
    // Só o hash vai ao banco; o token em claro só existe no cookie.
    token: hashSessionToken(token),
    expiresAt,
    createdAt: now,
    userAgent: opts.userAgent ?? null,
    ip: opts.ip ?? null,
  });

  return { token, expiresAt };
}

export async function destroySession(token: string): Promise<void> {
  const db = getDb();
  const [hashed, legacy] = storedTokenLookupValues("session", token);
  await db
    .delete(sessions)
    .where(or(eq(sessions.token, hashed), eq(sessions.token, legacy)));
}

export async function getSessionUser(): Promise<{
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
} | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  if (process.env.NODE_ENV !== "production" && token === "dev-session-token") {
    return { id: "dev-user-1", email: "dev@plutao.ai", name: "Dev User", avatarUrl: null };
  }

  const db = getDb();
  const now = new Date();

  const fetchByStoredToken = async (storedToken: string) => {
    const baseQuery = () =>
      db
        .select({
          userId: users.id,
          email: users.email,
          name: users.name,
          expiresAt: sessions.expiresAt,
        })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(and(eq(sessions.token, storedToken), gt(sessions.expiresAt, now)))
        .limit(1);
    try {
      // Foto de perfil (0056). Antes da migration a coluna não existe: a
      // leitura com foto falha e caímos para a leitura sem foto — a sessão
      // nunca quebra por causa da foto.
      const rows = await db
        .select({
          userId: users.id,
          email: users.email,
          name: users.name,
          avatarUrl: users.avatarUrl,
          expiresAt: sessions.expiresAt,
        })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(and(eq(sessions.token, storedToken), gt(sessions.expiresAt, now)))
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      return {
        id: row.userId,
        email: row.email,
        name: row.name,
        avatarUrl: row.avatarUrl ?? null,
      };
    } catch {
      const rows = await baseQuery();
      const row = rows[0];
      if (!row) return null;
      return { id: row.userId, email: row.email, name: row.name, avatarUrl: null };
    }
  };

  try {
    const [hashed, legacy] = storedTokenLookupValues("session", token);
    const user = await fetchByStoredToken(hashed);
    // Allowlist vale também para sessão já aberta: fora da lista, a
    // sessão não autentica (fail-closed). Dev token acima fica fora de
    // produção e não passa por aqui.
    if (user) return (await isEmailAllowed(user.email)) ? user : null;

    // Sessão anterior ao hash (token em claro na coluna): continua válida
    // e é migrada para hash neste uso, sem deslogar ninguém.
    const legacyUser = await fetchByStoredToken(legacy);
    if (!legacyUser) return null;
    if (!(await isEmailAllowed(legacyUser.email))) return null;
    try {
      await db
        .update(sessions)
        .set({ token: hashed })
        .where(eq(sessions.token, legacy));
    } catch {
      // Upgrade é oportunista: falhar nele não invalida a sessão.
    }
    return legacyUser;
  } catch {
    return null;
  }
}

export async function getAuthOrGuestUser(): Promise<{
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  isGuest: boolean;
  guestSession?: GuestSessionInfo | null;
} | null> {
  const user = await getSessionUser();
  if (user) {
    return { ...user, isGuest: false };
  }
  // Acesso só por allowlist: sem fallback de convidado. Cookie guest
  // antigo não autentica mais nada.
  return null;
}

export async function requireUser() {
  const user = await getSessionUser();
  if (!user) {
    throw new AuthError("UNAUTHORIZED");
  }
  return user;
}

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}
