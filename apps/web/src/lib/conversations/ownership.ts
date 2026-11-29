import { eq } from "drizzle-orm";
import { conversations } from "@plutao/db";
import { getDb } from "@/lib/db";

/** Ownership gate shared by PATCH/DELETE e pelo painel de eventos. */
export async function checkConversationOwnership(conversationId: string, userId: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (rows.length === 0 || rows[0].userId !== userId) {
    return { status: 404 as const, conversation: null };
  }
  return { status: 200 as const, conversation: rows[0] };
}
