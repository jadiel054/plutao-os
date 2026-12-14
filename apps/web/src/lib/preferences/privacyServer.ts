import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { resolvePrivacy, type PrivacyPreferences } from "./privacy";

/** Lê as preferências de privacidade efetivas do usuário (servidor). */
export async function getPrivacyPreferences(userId: string): Promise<PrivacyPreferences> {
  const db = getDb();
  const rows = await db
    .select({ preferences: users.preferences })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return resolvePrivacy(rows[0]?.preferences);
}
