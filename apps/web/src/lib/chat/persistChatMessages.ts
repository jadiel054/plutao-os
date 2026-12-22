import { and, asc, eq, sql } from "drizzle-orm";
import { conversations, messages as messagesTable } from "@plutao/db";
import { getDb } from "@/lib/db";
import { emitUserMessage, emitAssistantMessage } from "@/lib/events/appendConversationEvent";
import { sanitizeText } from "@/lib/security/sanitize";
import {
  sanitizeAssistantHistoryContent,
  sanitizeMessageMetadata,
} from "./historySanitize";

type Db = ReturnType<typeof getDb>;

/** Persist user+assistant pair and append scrubbed conversation events (G1/G2). */
export async function persistMessagePair(
  db: Db,
  conversationId: string | null,
  userText: string,
  assistantText: string,
  metadata?: Record<string, unknown>,
  opts?: { clientId?: string | null }
) {
  if (!conversationId) return;
  try {
    const now = new Date();
    const safeUserText = sanitizeText(userText);
    // Escrita já nasce limpa: evidência/JSON de tool nunca grava cru.
    const safeAssistantText = sanitizeAssistantHistoryContent(sanitizeText(assistantText));
    const clientId = opts?.clientId?.trim() ? opts.clientId.trim().slice(0, 128) : null;
    // A mensagem do usuário já foi gravada ANTES da execução (claim da
    // fila = queueState "delivered"; claim do turno = paired/executing,
    // histórico desde o início do turno): o par consome essa linha
    // (→ paired/paired) e grava só o assistente — sem duplicar o texto
    // no histórico. Com clientId a identidade manda (não o conteúdo);
    // sem ele, legado por conteúdo+delivered. Sem linha pré-gravada
    // (convidado/legado/falha de pré-gravação), par normal — e com
    // clientId a linha do usuário já nasce paired com ele, para o
    // retry do turno cair em duplicate em vez de reexecutar.
    let deliveredId: string | null = null;
    if (typeof (db as { select?: unknown }).select === "function") {
      if (clientId) {
        const rows = await db
          .select({ id: messagesTable.id, metadata: messagesTable.metadata })
          .from(messagesTable)
          .where(
            and(
              eq(messagesTable.conversationId, conversationId),
              eq(messagesTable.role, "user"),
              sql`${messagesTable.metadata}->>'clientId' = ${clientId}`
            )
          )
          .orderBy(asc(messagesTable.createdAt))
          .limit(1)
          .catch(() => []);
        const row = rows[0];
        if (row) {
          const rowMetadata =
            row.metadata && typeof row.metadata === "object"
              ? (row.metadata as Record<string, unknown>)
              : {};
          const alreadyPaired =
            rowMetadata.turnState === "paired" ||
            (rowMetadata.queueState === "paired" && !rowMetadata.turnState);
          if (alreadyPaired) {
            // Par já gravado para este clientId: persistir de novo
            // duplicaria o assistente. Idempotente: nada a fazer.
            return;
          }
          deliveredId = row.id;
        }
      } else {
        const delivered = await db
          .select({ id: messagesTable.id })
          .from(messagesTable)
          .where(
            and(
              eq(messagesTable.conversationId, conversationId),
              eq(messagesTable.role, "user"),
              eq(messagesTable.content, safeUserText),
              sql`${messagesTable.metadata}->>'queueState' = 'delivered'`
            )
          )
          .orderBy(asc(messagesTable.createdAt))
          .limit(1)
          .catch(() => []);
        deliveredId = delivered[0]?.id ?? null;
      }
    }
    if (deliveredId) {
      // Consumo atômico: só quem virar delivered/executing→paired pula
      // o user. Com clientId, perder a corrida = outro persist já
      // gravou o assistente — não duplicar.
      const consumed = await db
        .update(messagesTable)
        .set({
          metadata: sql`jsonb_set(jsonb_set(coalesce(${messagesTable.metadata}, '{}'::jsonb), '{queueState}', '"paired"'::jsonb), '{turnState}', '"paired"'::jsonb)`,
        })
        .where(
          and(
            eq(messagesTable.id, deliveredId),
            clientId
              ? sql`(${messagesTable.metadata}->>'queueState' in ('queued', 'delivered') or ${messagesTable.metadata}->>'turnState' in ('executing', 'released'))`
              : sql`${messagesTable.metadata}->>'queueState' = 'delivered'`
          )
        )
        .returning({ id: messagesTable.id })
        .catch(() => []);
      if (consumed.length === 0) {
        if (clientId) return;
        deliveredId = null;
      }
    }
    if (deliveredId) {
      await db.insert(messagesTable).values({
        conversationId,
        role: "assistant",
        content: safeAssistantText,
        metadata: metadata ? sanitizeMessageMetadata(metadata) : null,
        createdAt: new Date(now.getTime() + 10),
      });
    } else {
      await db.insert(messagesTable).values([
        {
          conversationId,
          role: "user",
          content: safeUserText,
          ...(clientId
            ? {
                metadata: {
                  clientId,
                  queueState: "paired",
                  turnState: "paired",
                },
              }
            : {}),
          createdAt: now,
        },
        {
          conversationId,
          role: "assistant",
          content: safeAssistantText,
          metadata: metadata ? sanitizeMessageMetadata(metadata) : null,
          createdAt: new Date(now.getTime() + 10),
        },
      ]);
    }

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
    const safe = sanitizeAssistantHistoryContent(sanitizeText(assistantText));
    await db.insert(messagesTable).values({
      conversationId,
      role: "assistant",
      content: safe,
      metadata: metadata ? sanitizeMessageMetadata(metadata) : null,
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
