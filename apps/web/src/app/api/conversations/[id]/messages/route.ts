import { NextRequest, NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { conversations, messages, type Db } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { extractGateIdsFromMessages, lookupGatesForUser, reconstructMessagesGateStatus } from "@/lib/chat/gateLookup";
import {
  sanitizeAssistantHistoryContent,
  sanitizeHistoryMessages,
} from "@/lib/chat/historySanitize";
import { filterQueuedFromHistory } from "@/lib/chat/serverQueueServer";

export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  const { id } = await params;
  try {
    const db = getDb();
    const convRows = await db
      .select({
        id: conversations.id,
        userId: conversations.userId,
        botId: conversations.botId,
      })
      .from(conversations)
      .where(eq(conversations.id, id))
      .limit(1);

    if (convRows.length === 0 || convRows[0].userId !== user.id) {
      return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
    }

    const allRows = await db
      .select({
        id: messages.id,
        conversationId: messages.conversationId,
        role: messages.role,
        content: messages.content,
        metadata: messages.metadata,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(asc(messages.createdAt));

    // Fatia E: mensagem ainda na fila do servidor não é turno — fora
    // do histórico (ela aparece rotulada na fila, via GET /api/chat/queue).
    const msgRows = filterQueuedFromHistory(allRows);

    const gateIds = extractGateIdsFromMessages(msgRows);
    if (gateIds.length === 0) {
      return NextResponse.json({ messages: sanitizeHistoryMessages(msgRows), conversation: { id: convRows[0].id, botId: convRows[0].botId } });
    }

    const gateMap = await lookupGatesForUser(user.id, gateIds);
    const updatedMsgRows = reconstructMessagesGateStatus(msgRows, gateMap);

    return NextResponse.json({ messages: sanitizeHistoryMessages(updatedMsgRows), conversation: { id: convRows[0].id, botId: convRows[0].botId } });
  } catch (err) {
    console.error("[GET /api/conversations/[id]/messages]", err);
    return NextResponse.json({ error: "Erro ao buscar mensagens" }, { status: 500 });
  }
}

const MAX_LOCAL_CONTENT = 24_000;

/**
 * POST /api/conversations/:id/messages
 * Persiste par user+assistant gerado NO MODO LOCAL (inferência no dispositivo),
 * mantendo compatibilidade com o histórico cloud (mesma tabela/messages).
 * Idempotência: metadata.clientMessageId — reenvio/retry não duplica.
 */
type QueryHost = Pick<Db, "insert" | "update">;

/**
 * Executa insert+update atomicamente em ambos os drivers:
 * Neon HTTP usa db.batch (transação do endpoint HTTP); drivers com
 * transação interativa, como node-postgres nos testes, usam transaction.
 */
async function runAtomic(
  db: Db,
  build: (host: QueryHost) => Array<PromiseLike<unknown>>
): Promise<unknown[]> {
  const httpDb = db as Db & {
    batch?: (queries: Array<PromiseLike<unknown>>) => Promise<unknown[]>;
  };
  const isNeonHttp =
    typeof httpDb.batch === "function" &&
    (db as unknown as { session?: { constructor?: { name?: string } } }).session
      ?.constructor?.name !== "NodePgSession";

  if (isNeonHttp && httpDb.batch) {
    return httpDb.batch(build(db));
  }

  return db.transaction(async (tx) => {
    const results: unknown[] = [];
    for (const query of build(tx as unknown as QueryHost)) {
      results.push(await query);
    }
    return results;
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  const { id } = await params;
  try {
    const db = getDb();
    const convRows = await db
      .select({ id: conversations.id, userId: conversations.userId })
      .from(conversations)
      .where(eq(conversations.id, id))
      .limit(1);

    if (convRows.length === 0 || convRows[0].userId !== user.id) {
      return NextResponse.json({ error: "Conversa não encontrada" }, { status: 404 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Payload inválido" }, { status: 400 });
    }
    const userText = typeof body.userText === "string" ? body.userText.slice(0, MAX_LOCAL_CONTENT) : "";
    const assistantTextRaw =
      typeof body.assistantText === "string" ? body.assistantText.slice(0, MAX_LOCAL_CONTENT) : "";
    // Modo local grava pela mesma sanitização central da escrita:
    // evidência/JSON cru do modelo local não entra no histórico.
    const assistantText = sanitizeAssistantHistoryContent(assistantTextRaw);
    if (!assistantText.trim()) {
      return NextResponse.json({ error: "assistantText é obrigatório" }, { status: 400 });
    }
    const clientMessageId =
      typeof body.clientMessageId === "string" && body.clientMessageId.trim()
        ? body.clientMessageId.trim().slice(0, 64)
        : null;
    const localModel = typeof body.model === "string" ? body.model.slice(0, 120) : null;

    const now = new Date();
    const values: Array<{ conversationId: string; role: string; content: string; metadata: Record<string, unknown> | null; createdAt: Date }> = [];
    if (userText.trim()) {
      values.push({
        conversationId: id,
        role: "user",
        content: userText,
        metadata: clientMessageId ? { clientMessageId, origin: "local" } : { origin: "local" },
        createdAt: now,
      });
    }
    values.push({
      conversationId: id,
      role: "assistant",
      content: assistantText,
      metadata: { origin: "local", model: localModel, ...(clientMessageId ? { clientMessageId } : {}) },
      createdAt: new Date(now.getTime() + 10),
    });
    // Idempotência ATÔMICA: o índice único parcial (migration 0034) resolve
    // corridas no banco. Neon HTTP não suporta transaction interativa:
    // nesse driver, insert + update precisam ir no batch transacional do Neon.
    const insertedResults = await runAtomic(db, (host) => [
      host
        .insert(messages)
        .values(values)
        .onConflictDoNothing()
        .returning({ id: messages.id }),
      host
        .update(conversations)
        .set({ updatedAt: new Date() })
        .where(eq(conversations.id, id)),
    ]);
    const inserted = insertedResults[0] as Array<{ id: string }>;
    const persisted = inserted.length > 0;
    return NextResponse.json({ persisted, duplicate: !persisted && values.length > 0 });
  } catch (err) {
    console.error("[POST /api/conversations/[id]/messages]", err);
    return NextResponse.json({ error: "Erro ao persistir mensagens locais" }, { status: 500 });
  }
}
