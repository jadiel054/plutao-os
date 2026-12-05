/**
 * Persistência do conhecimento PROFUNDO (`repo_analysis`, `repo_scan_state`,
 * migration 0045). Backends memory (testes/locais) e Drizzle (produção).
 * Fail-closed: tabelas ausentes ⇒ `available()`=false e o walker degrada
 * sem quebrar o núcleo e sem persistir conhecimento parcial como completo.
 */

import { and, asc, eq, sql } from "drizzle-orm";
import { repoAnalysis, repoScanState } from "@plutao/db";
import { getDb } from "@/lib/db";
import type { ContentFacts } from "./contentAnalyzer";

/**
 * Status HONESTO de cada arquivo:
 *   - pending: na fila, ainda não processado;
 *   - analyzed: compreendido COMPLETAMENTE (AST/parse estrutural real);
 *   - partial: conteúdo lido e fatos extraídos, mas SEM compreensão completa;
 *   - unsupported: formato sem análise semântica (markdown, texto, outros);
 *   - skipped: excluído INTENCIONALMENTE (binário, gerado, lock);
 *   - failed: leitura/registro falhou (com lastError).
 */
export type AnalysisStatus = "pending" | "analyzed" | "partial" | "unsupported" | "skipped" | "failed";

export type AnalysisCoverage = {
  total: number;
  analyzed: number;
  partial: number;
  unsupported: number;
  skipped: number;
  pending: number;
  failed: number;
};

export type RepoAnalysisRecord = {
  repo: string;
  headSha: string;
  path: string;
  blobSha: string | null;
  status: AnalysisStatus;
  analysisKind: string;
  summary: string | null;
  facts: Partial<ContentFacts>;
  relations: string[];
  bytes: number | null;
  attempts: number;
  lastError: string | null;
  analyzedAt: string | null;
};

export type RepoScanStateRecord = {
  repo: string;
  lastHeadSha: string | null;
  cursorPath: string | null;
  coverageTotal: number;
  coverageAnalyzed: number;
  coveragePartial: number;
  coverageUnsupported: number;
  coverageSkipped: number;
  coverageFailed: number;
  lastFullScanAt: string | null;
};

export type AnalysisUpsert = {
  path: string;
  blobSha?: string | null;
  status: AnalysisStatus;
  /** Técnica usada: "ast", "json", "regex", "format" — auditoria da profundidade. */
  analysisKind?: string;
  summary?: string | null;
  facts?: Partial<ContentFacts>;
  relations?: string[];
  bytes?: number | null;
  lastError?: string | null;
};

export type AnalysisQuery = {
  status?: AnalysisStatus | null;
  pathPrefix?: string | null;
  pathContains?: string | null;
  limit?: number;
};

export interface RepoAnalysisStore {
  readonly backend: "memory" | "drizzle";
  available(): Promise<boolean>;
  getBlobSha(userId: string, repo: string, path: string): Promise<string | null>;
  list(userId: string, repo: string, query?: AnalysisQuery): Promise<RepoAnalysisRecord[]>;
  upsert(userId: string, repo: string, headSha: string, entry: AnalysisUpsert): Promise<void>;
  upsertMany(userId: string, repo: string, headSha: string, entries: readonly AnalysisUpsert[]): Promise<void>;
  /** Marca como pending tudo que ainda não tem análise do HEAD corrente. */
  ensurePending(userId: string, repo: string, headSha: string, paths: readonly string[], blobShas?: Readonly<Record<string, string>>): Promise<number>;
  coverage(userId: string, repo: string): Promise<AnalysisCoverage>;
}

export interface RepoScanStateStore {
  readonly backend: "memory" | "drizzle";
  available(): Promise<boolean>;
  get(userId: string, repo: string): Promise<RepoScanStateRecord | null>;
  save(userId: string, repo: string, patch: Partial<Omit<RepoScanStateRecord, "repo">>): Promise<void>;
}

export function createMemoryRepoAnalysisStore(): RepoAnalysisStore {
  const rows = new Map<string, RepoAnalysisRecord>();
  const key = (userId: string, repo: string, path: string) => `${userId}\u0000${repo}\u0000${path}`;

  const store: RepoAnalysisStore = {
    backend: "memory",
    async available() {
      return true;
    },
    async getBlobSha(userId, repo, path) {
      return rows.get(key(userId, repo, path))?.blobSha ?? null;
    },
    async list(userId, repo, query = {}) {
      const prefix = `${userId}\u0000${repo}\u0000`;
      let out = [...rows.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
      if (query.status) out = out.filter((r) => r.status === query.status);
      if (query.pathPrefix) out = out.filter((r) => r.path.startsWith(query.pathPrefix!));
      if (query.pathContains) out = out.filter((r) => r.path.includes(query.pathContains!));
      out.sort((a, b) => a.path.localeCompare(b.path));
      return query.limit ? out.slice(0, query.limit) : out;
    },
    async upsert(userId, repo, headSha, entry) {
      const k = key(userId, repo, entry.path);
      const prev = rows.get(k);
      rows.set(k, {
        repo,
        headSha,
        path: entry.path,
        blobSha: entry.blobSha ?? prev?.blobSha ?? null,
        status: entry.status,
        analysisKind: entry.analysisKind ?? prev?.analysisKind ?? "content",
        summary: entry.summary ?? (entry.status === "analyzed" ? prev?.summary ?? null : null),
        facts: entry.facts ?? prev?.facts ?? {},
        relations: entry.relations ?? prev?.relations ?? [],
        bytes: entry.bytes ?? prev?.bytes ?? null,
        attempts: (prev?.attempts ?? 0) + 1,
        lastError: entry.lastError ?? null,
        analyzedAt: entry.status === "analyzed" ? new Date().toISOString() : prev?.analyzedAt ?? null,
      });
    },
    async upsertMany(userId, repo, headSha, entries) {
      for (const entry of entries) await store.upsert(userId, repo, headSha, entry);
    },
    async ensurePending(userId, repo, headSha, paths, blobShas) {
      let created = 0;
      for (const path of paths) {
        const k = key(userId, repo, path);
        const prev = rows.get(k);
        const blobSha = blobShas?.[path] ?? null;
        if (!prev || prev.status !== "analyzed" || prev.blobSha !== blobSha) {
          rows.set(k, {
            repo,
            headSha,
            path,
            blobSha,
            status: prev?.status === "analyzed" && prev.blobSha === blobSha ? "analyzed" : "pending",
            analysisKind: "content",
            summary: prev?.status === "analyzed" && prev.blobSha === blobSha ? prev.summary : null,
            facts: prev?.status === "analyzed" && prev.blobSha === blobSha ? prev.facts : {},
            relations: prev?.relations ?? [],
            bytes: prev?.bytes ?? null,
            attempts: prev?.attempts ?? 0,
            lastError: prev?.lastError ?? null,
            analyzedAt: prev?.analyzedAt ?? null,
          });
          if (rows.get(k)!.status === "pending") created++;
        }
      }
      return created;
    },
    async coverage(userId, repo) {
      const prefix = `${userId}\u0000${repo}\u0000`;
      const all = [...rows.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
      const by = (s: AnalysisStatus) => all.filter((r) => r.status === s).length;
      return {
        total: all.length,
        analyzed: by("analyzed"),
        partial: by("partial"),
        unsupported: by("unsupported"),
        skipped: by("skipped"),
        pending: by("pending"),
        failed: by("failed"),
      };
    },
  };
  return store;
}

export function createMemoryRepoScanStateStore(): RepoScanStateStore {
  const rows = new Map<string, RepoScanStateRecord>();
  return {
    backend: "memory",
    async available() {
      return true;
    },
    async get(userId, repo) {
      return rows.get(`${userId}\u0000${repo}`) ?? null;
    },
    async save(userId, repo, patch) {
      const k = `${userId}\u0000${repo}`;
      const prev = rows.get(k);
      rows.set(k, {
        repo,
        lastHeadSha: patch.lastHeadSha ?? prev?.lastHeadSha ?? null,
        cursorPath: patch.cursorPath !== undefined ? patch.cursorPath : prev?.cursorPath ?? null,
        coverageTotal: patch.coverageTotal ?? prev?.coverageTotal ?? 0,
        coverageAnalyzed: patch.coverageAnalyzed ?? prev?.coverageAnalyzed ?? 0,
        coveragePartial: patch.coveragePartial ?? prev?.coveragePartial ?? 0,
        coverageUnsupported: patch.coverageUnsupported ?? prev?.coverageUnsupported ?? 0,
        coverageSkipped: patch.coverageSkipped ?? prev?.coverageSkipped ?? 0,
        coverageFailed: patch.coverageFailed ?? prev?.coverageFailed ?? 0,
        lastFullScanAt: patch.lastFullScanAt ?? prev?.lastFullScanAt ?? null,
      });
    },
  };
}

export function createDrizzleRepoAnalysisStore(): RepoAnalysisStore {
  const db = () => getDb();

  const store: RepoAnalysisStore = {
    backend: "drizzle",
    async available() {
      try {
        await db().select({ probe: repoAnalysis.id }).from(repoAnalysis).limit(1);
        return true;
      } catch {
        return false;
      }
    },
    async getBlobSha(userId, repo, path) {
      const rows = await db()
        .select({ blobSha: repoAnalysis.blobSha })
        .from(repoAnalysis)
        .where(and(eq(repoAnalysis.userId, userId), eq(repoAnalysis.repo, repo), eq(repoAnalysis.path, path)))
        .limit(1);
      return rows[0]?.blobSha ?? null;
    },
    async list(userId, repo, query = {}) {
      const conditions = [eq(repoAnalysis.userId, userId), eq(repoAnalysis.repo, repo)];
      if (query.status) conditions.push(eq(repoAnalysis.status, query.status));
      const rows = await db()
        .select()
        .from(repoAnalysis)
        .where(and(...conditions))
        .orderBy(asc(repoAnalysis.path))
        .limit(query.limit ?? 500);
      let mapped = rows.map((row) => ({
        repo: row.repo,
        headSha: row.headSha,
        path: row.path,
        blobSha: row.blobSha,
        status: (row.status as AnalysisStatus) ?? "pending",
        analysisKind: row.analysisKind,
        summary: row.summary,
        facts: (row.facts ?? {}) as Partial<ContentFacts>,
        relations: Array.isArray(row.relations) ? (row.relations as string[]) : [],
        bytes: row.bytes,
        attempts: row.attempts,
        lastError: row.lastError,
        analyzedAt: row.analyzedAt instanceof Date ? row.analyzedAt.toISOString() : row.analyzedAt ? String(row.analyzedAt) : null,
      }));
      if (query.pathPrefix) mapped = mapped.filter((r) => r.path.startsWith(query.pathPrefix!));
      if (query.pathContains) mapped = mapped.filter((r) => r.path.includes(query.pathContains!));
      return mapped;
    },
    async upsert(userId, repo, headSha, entry) {
      await db()
        .insert(repoAnalysis)
        .values({
          userId,
          repo,
          headSha,
          path: entry.path,
          blobSha: entry.blobSha ?? null,
          status: entry.status,
          summary: entry.summary ?? null,
          facts: entry.facts ?? {},
          relations: entry.relations ?? [],
          bytes: entry.bytes ?? null,
          attempts: 1,
          lastError: entry.lastError ?? null,
          analyzedAt: entry.status === "analyzed" ? new Date() : null,
        })
        .onConflictDoUpdate({
          target: [repoAnalysis.userId, repoAnalysis.repo, repoAnalysis.path],
          set: {
            headSha,
            blobSha: entry.blobSha ?? null,
            status: entry.status,
            summary: entry.summary ?? null,
            facts: entry.facts ?? {},
            relations: entry.relations ?? [],
            bytes: entry.bytes ?? null,
            attempts: sql`${repoAnalysis.attempts} + 1`,
            lastError: entry.lastError ?? null,
            analyzedAt: entry.status === "analyzed" ? new Date() : null,
            updatedAt: new Date(),
          },
        });
    },
    async upsertMany(userId, repo, headSha, entries) {
      for (const entry of entries) await store.upsert(userId, repo, headSha, entry);
    },
    async ensurePending(userId, repo, headSha, paths, blobShas) {
      let created = 0;
      for (const path of paths) {
        const blobSha = blobShas?.[path] ?? null;
        const inserted = await db()
          .insert(repoAnalysis)
          .values({ userId, repo, headSha, path, blobSha, status: "pending" })
          .onConflictDoUpdate({
            target: [repoAnalysis.userId, repoAnalysis.repo, repoAnalysis.path],
            set: {
              headSha,
              updatedAt: new Date(),
              // blob_sha mudou ⇒ conteúdo mudou ⇒ volta para pending.
              status: sql`CASE WHEN ${repoAnalysis.blobSha} IS DISTINCT FROM ${blobSha} THEN 'pending' ELSE ${repoAnalysis.status} END`,
            },
          })
          .returning({ status: repoAnalysis.status });
        if (inserted[0]?.status === "pending") created++;
      }
      return created;
    },
    async coverage(userId, repo) {
      const rows = await db()
        .select({ status: repoAnalysis.status, count: sql<number>`count(*)::int` })
        .from(repoAnalysis)
        .where(and(eq(repoAnalysis.userId, userId), eq(repoAnalysis.repo, repo)))
        .groupBy(repoAnalysis.status);
      const by = (s: string) => Number(rows.find((r) => r.status === s)?.count ?? 0);
      return {
        total: rows.reduce((acc, r) => acc + Number(r.count), 0),
        analyzed: by("analyzed"),
        partial: by("partial"),
        unsupported: by("unsupported"),
        skipped: by("skipped"),
        pending: by("pending"),
        failed: by("failed"),
      };
    },
  };
  return store;
}

export function createDrizzleRepoScanStateStore(): RepoScanStateStore {
  const db = () => getDb();
  return {
    backend: "drizzle",
    async available() {
      try {
        await db().select({ probe: repoScanState.id }).from(repoScanState).limit(1);
        return true;
      } catch {
        return false;
      }
    },
    async get(userId, repo) {
      const rows = await db()
        .select()
        .from(repoScanState)
        .where(and(eq(repoScanState.userId, userId), eq(repoScanState.repo, repo)))
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      return {
        repo: row.repo,
        lastHeadSha: row.lastHeadSha,
        cursorPath: row.cursorPath,
        coverageTotal: row.coverageTotal,
        coverageAnalyzed: row.coverageAnalyzed,
        coveragePartial: row.coveragePartial,
        coverageUnsupported: row.coverageUnsupported,
        coverageSkipped: row.coverageSkipped,
        coverageFailed: row.coverageFailed,
        lastFullScanAt: row.lastFullScanAt instanceof Date ? row.lastFullScanAt.toISOString() : row.lastFullScanAt ? String(row.lastFullScanAt) : null,
      };
    },
    async save(userId, repo, patch) {
      await db()
        .insert(repoScanState)
        .values({
          userId,
          repo,
          lastHeadSha: patch.lastHeadSha ?? null,
          cursorPath: patch.cursorPath ?? null,
          coverageTotal: patch.coverageTotal ?? 0,
          coverageAnalyzed: patch.coverageAnalyzed ?? 0,
          coveragePartial: patch.coveragePartial ?? 0,
          coverageUnsupported: patch.coverageUnsupported ?? 0,
          coverageSkipped: patch.coverageSkipped ?? 0,
          coverageFailed: patch.coverageFailed ?? 0,
          lastFullScanAt: patch.lastFullScanAt ? new Date(patch.lastFullScanAt) : null,
        })
        .onConflictDoUpdate({
          target: [repoScanState.userId, repoScanState.repo],
          set: {
            lastHeadSha: patch.lastHeadSha ?? undefined,
            cursorPath: patch.cursorPath !== undefined ? patch.cursorPath : undefined,
            coverageTotal: patch.coverageTotal ?? undefined,
            coverageAnalyzed: patch.coverageAnalyzed ?? undefined,
            coveragePartial: patch.coveragePartial ?? undefined,
            coverageUnsupported: patch.coverageUnsupported ?? undefined,
            coverageSkipped: patch.coverageSkipped ?? undefined,
            coverageFailed: patch.coverageFailed ?? undefined,
            lastFullScanAt: patch.lastFullScanAt ? new Date(patch.lastFullScanAt) : undefined,
            updatedAt: new Date(),
          },
        });
    },
  };
}
