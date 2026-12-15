import { getDb } from "@/lib/db";
import { users } from "@plutao/db";
import { eq } from "drizzle-orm";
import { ensureUserInFounderWaitlist } from "./waitlist";
import { sanitizeSocialAvatarUrl } from "./avatarImage";

export async function getOrCreateUserByEmail(
  email: string,
  name?: string | null,
  socialAvatar?: { url?: unknown; source: "google" | "github" } | null
): Promise<{ id: string; email: string; name: string | null; isNewUser: boolean }> {
  const avatarUrl = sanitizeSocialAvatarUrl(socialAvatar?.url);
  const normalizedEmail = email.trim().toLowerCase();
  const db = getDb();

  // 1. Account linking check: if user already exists, return existing user
  const existingRows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
    })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (existingRows.length > 0) {
    const existing = existingRows[0];
    // Foto da conta social reconhecida automaticamente — mas nunca por cima
    // de uma foto enviada manualmente (avatar_source = "upload"). Antes da
    // migration 0056 a coluna não existe: o login segue sem foto.
    if (avatarUrl && socialAvatar) {
      try {
        const current = await db
          .select({ avatarSource: users.avatarSource })
          .from(users)
          .where(eq(users.id, existing.id))
          .limit(1);
        if (current[0]?.avatarSource !== "upload") {
          await db
            .update(users)
            .set({ avatarUrl, avatarSource: socialAvatar.source, updatedAt: new Date() })
            .where(eq(users.id, existing.id));
        }
      } catch {
        /* sem migration ainda: identidade por nome/email continua */
      }
    }
    // Ensure existing user is also in waitlist
    await ensureUserInFounderWaitlist(normalizedEmail);
    return {
      id: existing.id,
      email: existing.email,
      name: existing.name,
      isNewUser: false,
    };
  }

  // 2. Create new user without password (passwordHash = null for social / magic link)
  const baseValues = {
    email: normalizedEmail,
    name: name ? name.trim() : null,
    passwordHash: null,
    emailVerifiedAt: new Date(),
  };
  let inserted;
  try {
    inserted = await db
      .insert(users)
      .values(
        avatarUrl && socialAvatar
          ? { ...baseValues, avatarUrl, avatarSource: socialAvatar.source }
          : baseValues
      )
      .returning({ id: users.id, email: users.email, name: users.name });
  } catch {
    inserted = await db
      .insert(users)
      .values(baseValues)
      .returning({ id: users.id, email: users.email, name: users.name });
  }

  const newUser = inserted[0];

  // 3. Ensure new user enters founder waitlist
  await ensureUserInFounderWaitlist(normalizedEmail);

  return {
    id: newUser.id,
    email: newUser.email,
    name: newUser.name,
    isNewUser: true,
  };
}
