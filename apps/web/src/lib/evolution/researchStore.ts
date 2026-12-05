/**
 * Memória de pesquisa externa (`research_sessions`, migration 0045).
 * Dedup por hash da pergunta; fontes com EVIDÊNCIA de acesso real
 * (bytes + hash do conteúdo); vínculo com a sessão anterior para detectar
 * mudanças sem repetir pesquisas idênticas.
 */

import { and, desc, eq } from "drizzle-orm";
import { researchSessions } from "@plutao/db";
import { getDb } from "@/lib/db";

export type ResearchSourceRecord = {
  url: string;
  title: string;
  /** true SOMENTE quando o conteúdo foi efetivamente lido (não apenas snippet). */
  fetched: boolean;
  bytes: number;
  contentHash: string;
  fetchedAt: string;
};

export type ResearchAlternative = {
  name: string;
  pros: string[];
  cons: string[];
  cost: string;
  risk: string;
};

export type ResearchSessionRecord = {
  id: string;
  userId: string;
  questionHash: string;
  question: string;
  topic: string;
  /** Coluna text sem constraint no banco; "incomplete" = só snippets (não é sucesso). */
  status: "running" | "succeeded" | "failed" | "incomplete";
  sources: ResearchSourceRecord[];
  findings: { subject: string; detail: string; evidence: string[]; priority: "low" | "medium" | "high" }[];
  alternatives: ResearchAlternative[];
  conclusions: string | null;
  previousSessionId: string | null;
  changedSinceLast: boolean | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type ResearchSessionDraft = {
  question: string;
  topic: string;
  sources?: ResearchSourceRecord[];
  findings?: ResearchSessionRecord["findings"];
  alternatives?: ResearchAlternative[];
  conclusions?: string | null;
  previousSessionId?: string | null;
  changedSinceLast?: boolean | null;
  status?: ResearchSessionRecord["status"];
};

export interface ResearchSessionStore {
  readonly backend: "memory" | "drizzle";
  available(): Promise<boolean>;
  /** Sessão mais recente da MESMA pergunta (dedup: evitar repetição). */
  findLatestByQuestion(userId: string, questionHash: string): Promise<ResearchSessionRecord | null>;
  /** Sessões anteriores do mesmo tópico (contexto de evolução tecnológica). */
  listByTopic(userId: string, topic: string, limit?: number): Promise<ResearchSessionRecord[]>;
  save(userId: string, draft: ResearchSessionDraft): Promise<ResearchSessionRecord>;
  update(userId: string, sessionId: string, patch: Partial<ResearchSessionDraft>): Promise<void>;
}

/** Hash estável (FNV-1a duplo) da pergunta normalizada. */
export function questionHashOf(question: string): string {
  const normalized = String(question ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  let h1 = 0xdeadbeef ^ normalized.length;
  let h2 = 0x41c6ce57 ^ normalized.length;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16) + (h1 >>> 0).toString(16);
}

/** Hash do conteúdo da fonte: base da detecção de mudanças entre sessões. */
export function contentHashOf(text: string): string {
  let h1 = 0xdeadbeef ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h1 = Math.imul(h1 ^ text.charCodeAt(i), 2654435761);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  return (h1 >>> 0).toString(16);
}

function nowIso(): string {
  return new Date().toISOString();
}

export function createMemoryResearchSessionStore(): ResearchSessionStore {
  const rows = new Map<string, ResearchSessionRecord>();
  const saveOrder = new Map<string, number>();
  let seq = 0;
  let savedCount = 0;
  const uid = () => `res-${(seq++).toString(36)}-${Date.now().toString(36)}`;

  const store: ResearchSessionStore = {
    backend: "memory",
    async available() {
      return true;
    },
    async findLatestByQuestion(userId, questionHash) {
      const all = [...rows.values()].filter((r) => r.userId === userId && r.questionHash === questionHash);
      all.sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) ||
          (saveOrder.get(b.id) ?? 0) - (saveOrder.get(a.id) ?? 0)
      );
      return all[0] ?? null;
    },
    async listByTopic(userId, topic, limit = 5) {
      const all = [...rows.values()].filter((r) => r.userId === userId && r.topic === topic);
      all.sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) ||
          (saveOrder.get(b.id) ?? 0) - (saveOrder.get(a.id) ?? 0)
      );
      return all.slice(0, limit);
    },
    async save(userId, draft) {
      const hash = questionHashOf(draft.question);
      const rec: ResearchSessionRecord = {
        id: uid(),
        userId,
        questionHash: hash,
        question: draft.question,
        topic: draft.topic,
        status: draft.status ?? "running",
        sources: draft.sources ?? [],
        findings: draft.findings ?? [],
        alternatives: draft.alternatives ?? [],
        conclusions: draft.conclusions ?? null,
        previousSessionId: draft.previousSessionId ?? null,
        changedSinceLast: draft.changedSinceLast ?? null,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        completedAt: draft.status && draft.status !== "running" ? nowIso() : null,
      };
      rows.set(rec.id, rec);
      saveOrder.set(rec.id, ++savedCount);
      return rec;
    },
    async update(userId, sessionId, patch) {
      const rec = rows.get(sessionId);
      if (!rec || rec.userId !== userId) return;
      Object.assign(rec, {
        ...patch,
        updatedAt: nowIso(),
        completedAt: patch.status && patch.status !== "running" ? nowIso() : rec.completedAt,
      });
    },
  };
  return store;
}

type DrizzleRow = typeof researchSessions.$inferSelect;

function toRecord(row: DrizzleRow): ResearchSessionRecord {
  return {
    id: row.id,
    userId: row.userId,
    questionHash: row.questionHash,
    question: row.question,
    topic: row.topic,
    status: (row.status as ResearchSessionRecord["status"]) ?? "running",
    sources: Array.isArray(row.sources) ? (row.sources as ResearchSourceRecord[]) : [],
    findings: Array.isArray(row.findings) ? (row.findings as ResearchSessionRecord["findings"]) : [],
    alternatives: Array.isArray(row.alternatives) ? (row.alternatives as ResearchAlternative[]) : [],
    conclusions: row.conclusions,
    previousSessionId: row.previousSessionId,
    changedSinceLast: row.changedSinceLast,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    completedAt: row.completedAt instanceof Date ? row.completedAt.toISOString() : row.completedAt ? String(row.completedAt) : null,
  };
}

export function createDrizzleResearchSessionStore(): ResearchSessionStore {
  const db = () => getDb();
  return {
    backend: "drizzle",
    async available() {
      try {
        await db().select({ probe: researchSessions.id }).from(researchSessions).limit(1);
        return true;
      } catch {
        return false;
      }
    },
    async findLatestByQuestion(userId, questionHash) {
      const rows = await db()
        .select()
        .from(researchSessions)
        .where(and(eq(researchSessions.userId, userId), eq(researchSessions.questionHash, questionHash)))
        .orderBy(desc(researchSessions.createdAt))
        .limit(1);
      return rows[0] ? toRecord(rows[0]) : null;
    },
    async listByTopic(userId, topic, limit = 5) {
      const rows = await db()
        .select()
        .from(researchSessions)
        .where(and(eq(researchSessions.userId, userId), eq(researchSessions.topic, topic)))
        .orderBy(desc(researchSessions.createdAt))
        .limit(Math.min(20, Math.max(1, limit)));
      return rows.map(toRecord);
    },
    async save(userId, draft) {
      const [row] = await db()
        .insert(researchSessions)
        .values({
          userId,
          questionHash: questionHashOf(draft.question),
          question: draft.question,
          topic: draft.topic,
          status: draft.status ?? "running",
          sources: draft.sources ?? [],
          findings: draft.findings ?? [],
          alternatives: draft.alternatives ?? [],
          conclusions: draft.conclusions ?? null,
          previousSessionId: draft.previousSessionId ?? null,
          changedSinceLast: draft.changedSinceLast ?? null,
          completedAt: draft.status && draft.status !== "running" ? new Date() : null,
        })
        .returning();
      return toRecord(row);
    },
    async update(userId, sessionId, patch) {
      await db()
        .update(researchSessions)
        .set({
          status: patch.status,
          sources: patch.sources,
          findings: patch.findings,
          alternatives: patch.alternatives,
          conclusions: patch.conclusions === undefined ? undefined : patch.conclusions,
          changedSinceLast: patch.changedSinceLast === undefined ? undefined : patch.changedSinceLast,
          updatedAt: new Date(),
          completedAt: patch.status && patch.status !== "running" ? new Date() : undefined,
        })
        .where(and(eq(researchSessions.id, sessionId), eq(researchSessions.userId, userId)));
    },
  };
}

/**
 * Detecta o que MUDOU desde a última sessão: fontes com hash de conteúdo
 * diferente, fontes novas, e conclusões distintas.
 */
export function diffAgainstPrevious(
  previous: ResearchSessionRecord | null,
  current: { sources: ResearchSourceRecord[]; conclusions: string | null }
): { changed: boolean; changes: string[] } {
  if (!previous) return { changed: true, changes: ["primeira pesquisa sobre este tópico"] };
  const changes: string[] = [];
  const prevByHash = new Map(previous.sources.filter((s) => s.fetched).map((s) => [s.url, s]));
  const currByHash = new Map(current.sources.filter((s) => s.fetched).map((s) => [s.url, s]));

  for (const [url, curr] of currByHash) {
    const prev = prevByHash.get(url);
    if (!prev) {
      changes.push(`nova fonte acessada: ${url}`);
    } else if (prev.contentHash !== curr.contentHash) {
      changes.push(`conteúdo alterado desde a última consulta: ${url}`);
    }
  }
  for (const url of prevByHash.keys()) {
    if (!currByHash.has(url)) changes.push(`fonte anterior não mais acessível: ${url}`);
  }
  if (previous.conclusions && current.conclusions && previous.conclusions !== current.conclusions) {
    changes.push("conclusão atualizada");
  }
  return { changed: changes.length > 0, changes };
}
