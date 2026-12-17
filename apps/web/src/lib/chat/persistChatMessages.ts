import { eq } from "drizzle-orm";
import { conversations, messages as messagesTable } from "@plutao/db";
import { getDb } from "@/lib/db";
import { emitUserMessage, emitAssistantMessage } from "@/lib/events/appendConversationEvent";
import { sanitizeText } from "@/lib/security/sanitize";

type Db = ReturnType<typeof getDb>;

/** Persist user+assistant pair and append scrubbed conversation events (G1/G2). */
export async function persistMessagePair(
  db: Db,
  conversationId: string | null,
  userText: string,
  assistantText: string,
  metadata?: Record<string, unknown>
) {
  if (!conversationId) return;
  try {
    const now = new Date();
    const safeUserText = sanitizeText(userText);
    const safeAssistantText = sanitizeText(assistantText);
    await db.insert(messagesTable).values([
      {
        conversationId,
        role: "user",
        content: safeUserText,
        createdAt: now,
      },
      {
        conversationId,
        role: "assistant",
        content: safeAssistantText,
        metadata: metadata ?? null,
        createdAt: new Date(now.getTime() + 10),
      },
    ]);

    await db
      .update(conversations)
      .set({ updatedAt: new Date() })
      .where(eq(conversations.id, conversationId));

    // Ordenação: user seq < assistant seq (cadeia await, não paralelo)
    void (async () => {
      try {
        await emitUserMessage(conversationId, safeUserText);
        await emitAssistantMessage(conversationId, safeAssistantText);
      } catch (e) {
        console.error("[events persistMessagePair ordered]", e);
      }
    })();
  } catch (err) {
    console.error("[persistMessagePair error - chat response preserved]", err);
  }
}

/** Mensagem final do agente fora de um turno (ex.: build durável concluído). */
export async function persistAssistantMessage(
  conversationId: string | null,
  assistantText: string,
  metadata?: Record<string, unknown>
) {
  if (!conversationId || !assistantText.trim()) return;
  try {
    const db = getDb();
    const safe = sanitizeText(assistantText);
    await db.insert(messagesTable).values({
      conversationId,
      role: "assistant",
      content: safe,
      metadata: metadata ?? null,
      createdAt: new Date(),
    });
    await db
      .update(conversations)
      .set({ updatedAt: new Date() })
      .where(eq(conversations.id, conversationId));
    await emitAssistantMessage(conversationId, safe).catch(() => undefined);
  } catch (err) {
    console.error("[persistAssistantMessage error]", err);
  }
}
