/**
 * Persistência do autoconhecimento do repositório (tabela `repo_knowledge`,
 * migration 0044 — aplicação no Neon pelo mantenedor).
 *
 * Dois backends:
 *   - createMemoryRepoKnowledgeStore(): determinístico, para testes unitários
 *     e fluxos locais (nunca usado em produção).
 *   - createDrizzleRepoKnowledgeStore(): produção real (fail-closed: se a
 *     tabela ainda não foi aplicada, `available()`=false e o scanner DEGRADA
 *     de forma graciosa — o núcleo nunca quebra e nada é persistido em segredo).
 *
 * Escrita é sempre via `applyScan` (upsert único por (user, repo, path)),
 * preservando a garantia de HEAD SHA incremental.
 */

import { and, eq } from "drizzle-orm";
import { repoKnowledge } from "@plutao/db";
import { getDb } from "@/lib/db";
import { classifyPathRisk, type RepoRiskTier } from "./riskPolicy";

export type RepoKnowledgeEntry = {
  repo: string;
  headSha: string;
  path: string;
  kind: string;
  module: string | null;
  purpose: string | null;
  riskTier: RepoRiskTier;
  relations: string[];
  size: number | null;
  scannedAt: string;
};

export type RepoKnowledgeUpsert = Omit<RepoKnowledgeEntry, "riskTier" | "scannedAt"> & {
  riskTier?: RepoRiskTier;
};

export type RepoKnowledgeQuery = {
  module?: string | null;
  riskTier?: RepoRiskTier | null;
  pathPrefix?: string | null;
  pathContains?: string | null;
  limit?: number;
};

export interface RepoKnowledgeStore {
  readonly backend: "memory" | "drizzle";
  available(): Promise<boolean>;
  getHeadSha(userId: string, repo: string): Promise<string | null>;
  /** Aplica um scan completo/incremental e remove caminhos que saíram da árvore. */
  applyScan(userId: string, repo: string, headSha: string, entries: readonly RepoKnowledgeUpsert[]): Promise<number>;
  list(userId: string, repo: string, query?: RepoKnowledgeQuery): Promise<RepoKnowledgeEntry[]>;
}

export const DEFAULT_REPO = "jadiel054/plutao-os";

export function createMemoryRepoKnowledgeStore(): RepoKnowledgeStore {
  const rows = new Map<string, RepoKnowledgeEntry>();
  const key = (userId: string, repo: string, path: string) => `${userId}\u0000${repo}\u0000${path}`;

  return {
    backend: "memory",
    async available() {
      return true;
    },
    async getHeadSha(userId, repo) {
      for (const [k, row] of rows) {
        if (k.startsWith(`${userId}\u0000${repo}\u0000`)) return row.headSha;
      }
      return null;
    },
    async applyScan(_userId, repo, headSha, entries) {
      const scannedAt = new Date().toISOString();
      const seen = new Set<string>();
      for (const entry of entries) {
        const k = key(_userId, repo, entry.path);
        seen.add(entry.path);
        rows.set(k, {
          repo,
          headSha,
          path: entry.path,
          kind: entry.kind,
          module: entry.module ?? null,
          purpose: entry.purpose ?? null,
          riskTier: entry.riskTier ?? classifyPathRisk(entry.path).tier,
          relations: entry.relations ?? [],
          size: entry.size ?? null,
          scannedAt,
        });
      }
      for (const [k, row] of [...rows]) {
        if (row.repo === repo && k.startsWith(`${_userId}\u0000${repo}\u0000`) && !seen.has(row.path)) {
          rows.delete(k);
        }
      }
      return entries.length;
    },
    async list(userId, repo, query = {}) {
      const prefix = `${userId}\u0000${repo}\u0000`;
      let out = [...rows.entries()].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v);
      if (query.module) out = out.filter((r) => r.module === query.module);
      if (query.riskTier) out = out.filter((r) => r.riskTier === query.riskTier);
      if (query.pathPrefix) out = out.filter((r) => r.path.startsWith(query.pathPrefix!));
      if (query.pathContains) out = out.filter((r) => r.path.includes(query.pathContains!));
      out.sort((a, b) => a.path.localeCompare(b.path));
      return query.limit ? out.slice(0, query.limit) : out;
    },
  };
}

export function createDrizzleRepoKnowledgeStore(): RepoKnowledgeStore {
  return {
    backend: "drizzle",
    async available() {
      try {
        await getDb().select({ probe: repoKnowledge.id }).from(repoKnowledge).limit(1);
        return true;
      } catch {
        return false;
      }
    },
    async getHeadSha(userId, repo) {
      const rows = await getDb()
        .select({ headSha: repoKnowledge.headSha })
        .from(repoKnowledge)
        .where(and(eq(repoKnowledge.userId, userId), eq(repoKnowledge.repo, repo)))
        .limit(1);
      return rows[0]?.headSha ?? null;
    },
    async applyScan(userId, repo, headSha, entries) {
      const db = getDb();
      const scannedAt = new Date();
      for (const entry of entries) {
        const values = {
          userId,
          repo,
          headSha,
          path: entry.path,
          kind: entry.kind,
          module: entry.module ?? null,
          purpose: entry.purpose ?? null,
          riskTier: entry.riskTier ?? classifyPathRisk(entry.path).tier,
          relations: entry.relations ?? [],
          size: entry.size ?? null,
          scannedAt,
          updatedAt: scannedAt,
        };
        await db
          .insert(repoKnowledge)
          .values(values)
          .onConflictDoUpdate({
            target: [repoKnowledge.userId, repoKnowledge.repo, repoKnowledge.path],
            set: {
              headSha: values.headSha,
              kind: values.kind,
              module: values.module,
              purpose: values.purpose,
              riskTier: values.riskTier,
              relations: values.relations,
              size: values.size,
              scannedAt: values.scannedAt,
              updatedAt: values.updatedAt,
            },
          });
      }
      // Prune: remove caminhos que deixaram de existir na árvore do HEAD atual.
      const kept = new Set(entries.map((e) => e.path));
      const existing = await getDb()
        .select({ id: repoKnowledge.id, path: repoKnowledge.path })
        .from(repoKnowledge)
        .where(and(eq(repoKnowledge.userId, userId), eq(repoKnowledge.repo, repo)));
      for (const row of existing) {
        if (!kept.has(row.path)) {
          await db.delete(repoKnowledge).where(eq(repoKnowledge.id, row.id));
        }
      }
      return entries.length;
    },
    async list(userId, repo, query = {}) {
      const db = getDb();
      const conditions = [eq(repoKnowledge.userId, userId), eq(repoKnowledge.repo, repo)];
      if (query.module) conditions.push(eq(repoKnowledge.module, query.module));
      if (query.riskTier) conditions.push(eq(repoKnowledge.riskTier, query.riskTier));
      const rows = await db
        .select()
        .from(repoKnowledge)
        .where(and(...conditions));
      let mapped: RepoKnowledgeEntry[] = rows.map((row) => ({
        repo: row.repo,
        headSha: row.headSha,
        path: row.path,
        kind: row.kind,
        module: row.module,
        purpose: row.purpose,
        riskTier: (row.riskTier as RepoRiskTier) ?? "normal",
        relations: Array.isArray(row.relations) ? (row.relations as string[]) : [],
        size: row.size,
        scannedAt: row.scannedAt instanceof Date ? row.scannedAt.toISOString() : String(row.scannedAt),
      }));
      if (query.pathPrefix) mapped = mapped.filter((r) => r.path.startsWith(query.pathPrefix!));
      if (query.pathContains) mapped = mapped.filter((r) => r.path.includes(query.pathContains!));
      mapped.sort((a, b) => a.path.localeCompare(b.path));
      return query.limit ? mapped.slice(0, query.limit) : mapped;
    },
  };
}
