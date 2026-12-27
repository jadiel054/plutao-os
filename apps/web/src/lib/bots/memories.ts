/**
 * Memória durável por bot (0037).
 *
 * Distinta do histórico de conversa: entradas explícitas, persistentes,
 * isoladas por bot e controláveis pelo usuário. `kind` distingue informação
 * confirmada (fato fornecido) de inferência (conclusão do próprio bot);
 * conflitos/desatualização são tratados por `status` ("superseded").
 */

import { and, desc, eq } from "drizzle-orm";
import { botMemories } from "@plutao/db";
import { getDb } from "@/lib/db";
import { sanitizeText } from "@/lib/security/sanitize";

export const MEMORY_LIMITS = {
  maxEntries: 200,
  maxContent: 2000,
  /** Orçamento padrão de caracteres ao injetar memória no contexto do bot. */
  recallBudgetChars: 4000,
} as const;

export type BotMemoryRecord = {
  id: string;
  botId: string;
  content: string;
  kind: string;
  source: string;
  status: string;
  missionId: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function sanitizeMemoryContent(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const content = sanitizeText(raw.trim());
  if (!content) return null;
  return content.slice(0, MEMORY_LIMITS.maxContent);
}

export function sanitizeMemoryKind(raw: unknown): "confirmed" | "inferred" {
  return raw === "inferred" ? "inferred" : "confirmed";
}

export async function listBotMemories(
  botId: string,
  userId: string,
  opts: { includeSuperseded?: boolean } = {}
): Promise<BotMemoryRecord[]> {
  try {
    const rows = await getDb()
      .select()
      .from(botMemories)
      .where(and(eq(botMemories.botId, botId), eq(botMemories.userId, userId)))
      .orderBy(desc(botMemories.createdAt));
    const list = rows as BotMemoryRecord[];
    return opts.includeSuperseded ? list : list.filter((entry) => entry.status === "active");
  } catch (err) {
    console.error("[bots/memories] list falhou", err);
    return [];
  }
}

export type AddMemoryResult =
  | { ok: true; memory: BotMemoryRecord }
  | { ok: false; code: "INVALID_CONTENT" | "LIMIT_REACHED" | "PERSIST_FAILED" };

export async function addBotMemory(
  botId: string,
  userId: string,
  input: { content: unknown; kind?: unknown; source?: string; missionId?: string | null }
): Promise<AddMemoryResult> {
  const content = sanitizeMemoryContent(input.content);
  if (!content) return { ok: false, code: "INVALID_CONTENT" };
  try {
    const db = getDb();
    const existingRows = await db
      .select()
      .from(botMemories)
      .where(and(eq(botMemories.botId, botId), eq(botMemories.userId, userId)));
    const duplicate = (existingRows as BotMemoryRecord[]).find(
      (m) => m.status === "active" && m.content.trim().toLowerCase() === content.toLowerCase()
    );
    if (duplicate) return { ok: true, memory: duplicate };
    const existing = await db
      .select({ id: botMemories.id })
      .from(botMemories)
      .where(and(eq(botMemories.botId, botId), eq(botMemories.userId, userId)));
    if (existing.length >= MEMORY_LIMITS.maxEntries) {
      return { ok: false, code: "LIMIT_REACHED" };
    }
    const now = new Date();
    const inserted = await db
      .insert(botMemories)
      .values({
        userId,
        botId,
        content,
        kind: sanitizeMemoryKind(input.kind),
        source: input.source === "bot" || input.source === "mission" ? input.source : "user",
        status: "active",
        missionId: input.missionId ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return { ok: true, memory: inserted[0] as BotMemoryRecord };
  } catch (err) {
    console.error("[bots/memories] add falhou", err);
    return { ok: false, code: "PERSIST_FAILED" };
  }
}

/** Marca uma memória como substituída (desatualizada) sem apagar o histórico. */
export async function supersedeBotMemory(
  botId: string,
  userId: string,
  memoryId: string
): Promise<boolean> {
  try {
    const updated = await getDb()
      .update(botMemories)
      .set({ status: "superseded", updatedAt: new Date() })
      .where(and(eq(botMemories.id, memoryId), eq(botMemories.botId, botId), eq(botMemories.userId, userId)))
      .returning({ id: botMemories.id });
    return updated.length > 0;
  } catch (err) {
    console.error("[bots/memories] supersede falhou", err);
    return false;
  }
}

export async function deleteBotMemory(botId: string, userId: string, memoryId: string): Promise<boolean> {
  try {
    const removed = await getDb()
      .delete(botMemories)
      .where(and(eq(botMemories.id, memoryId), eq(botMemories.botId, botId), eq(botMemories.userId, userId)))
      .returning({ id: botMemories.id });
    return removed.length > 0;
  } catch (err) {
    console.error("[bots/memories] delete falhou", err);
    return false;
  }
}

const STOPWORDS = new Set("a o e de da do das dos em no na nos nas um uma uns umas para por com sem que se ao aos as os é ser foi como mais muito já não sim seu sua seus suas meu minha pelo pela isso esse essa este esta".split(" "));

export function memoryTokens(text: string): Set<string> {
  return new Set(
    text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !STOPWORDS.has(t))
  );
}

/**
 * Memória profunda (fatia Telegram Dictator, sem migration/pgvector):
 * relevância à tarefa atual vence recência pura — fato antigo pertinente
 * não é expulso por ruído recente. Sem consulta, mantém recência.
 * Confirmada pesa mais que inferida; desempate por recência.
 */
export function rankMemories<T extends { content: string; kind: string; createdAt: Date | null }>(
  memories: T[], query?: string | null, now: Date = new Date()
): T[] {
  const q = query ? memoryTokens(query) : new Set<string>();
  if (q.size === 0) return [...memories];
  const score = (m: T) => {
    const tokens = memoryTokens(m.content);
    let hits = 0;
    for (const t of q) if (tokens.has(t)) hits++;
    const relevance = hits / q.size;
    const ageDays = m.createdAt ? Math.max(0, (now.getTime() - m.createdAt.getTime()) / 86400000) : 365;
    const recency = 1 / (1 + ageDays / 30);
    return relevance * 10 + (m.kind === "confirmed" ? 0.5 : 0) + recency * 0.1;
  };
  return [...memories].sort((a, b) => score(b) - score(a));
}

/**
 * Recupera memórias ativas dentro do orçamento, ranqueadas por relevância
 * à consulta (objetivo/mensagem) quando houver; senão, mais recentes.
 */
export async function recallBotMemories(
  botId: string,
  userId: string,
  budgetChars: number = MEMORY_LIMITS.recallBudgetChars,
  query?: string | null
): Promise<Array<{ id: string; content: string; kind: string }>> {
  const memories = rankMemories(await listBotMemories(botId, userId), query);
  const picked: Array<{ id: string; content: string; kind: string }> = [];
  let budget = Math.max(0, budgetChars);
  for (const memory of memories) {
    if (budget <= 0) break;
    const content = memory.content.length <= budget ? memory.content : memory.content.slice(0, budget);
    if (!content) break;
    picked.push({ id: memory.id, content, kind: memory.kind });
    budget -= content.length;
  }
  return picked;
}
