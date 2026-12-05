/**
 * Persistência do ciclo de autoevolução (tabela `evolution_cycles`,
 * migration 0044). Backends memory (testes) e Drizzle (produção), com
 * degradação graciosa: a tabela ausente desabilita o ciclo, nunca quebra
 * o núcleo.
 */

import { and, desc, eq, inArray } from "drizzle-orm";
import { evolutionCycles } from "@plutao/db";
import { getDb } from "@/lib/db";

export type EvolutionFinding = {
  id: string;
  hash: string;
  kind: "gap" | "limitation" | "incomplete" | "opportunity" | "failure";
  subject: string;
  detail: string;
  evidence: string[];
  priority: "low" | "medium" | "high";
  /**
   * Proveniência: "external_research" = achado derivado de fonte EXTERNA
   * (pesquisa web/código externo) — nunca executa sem aprovação humana;
   * "internal" = achado do próprio sistema. Ausente = tratado como interno
   * (a camada extra de regex de URL continua ativa em binding.ts).
   */
  origin?: "external_research" | "internal";
  createdAt: string;
};

export type EvolutionDecision = {
  id: string;
  findingId?: string;
  action:
    | "research"
    | "plan_improvement"
    | "delegate_implementation"
    | "defer"
    | "reject"
    | "escalate"
    | "record_knowledge";
  justification: string;
  createdAt: string;
};

export type EvolutionResult = {
  id: string;
  decisionId?: string;
  status: "executed" | "failed" | "recorded";
  detail: string;
  missionId?: string | null;
  createdAt: string;
};

export type EvolutionCycleTerminalStatus = "succeeded" | "failed" | "superseded" | "blocked" | "deferred" | "escalated";

export type EvolutionCycleRecord = {
  id: string;
  userId: string;
  /**
   * `running` = trabalho pendente (delegação em curso, validação faltando).
   * Fecho EXPLICITO: succeeded (com evidência de resultado), blocked,
   * deferred, escalated, failed, superseded — nunca "concluído" sem
   * evidência apenas porque uma missão foi criada.
   */
  status: "running" | EvolutionCycleTerminalStatus;
  step: number;
  trigger: string;
  baseHeadSha: string | null;
  findings: EvolutionFinding[];
  decisions: EvolutionDecision[];
  results: EvolutionResult[];
  report: string | null;
  missionId: string | null;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
};

function shaOf(value: unknown): string {
  const data = JSON.stringify(value ?? "");
  let h1 = 0xdeadbeef ^ data.length;
  let h2 = 0x41c6ce57 ^ data.length;
  for (let i = 0; i < data.length; i++) {
    const ch = data.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** Hash de dedup: mesmo assunto+detalhe ⇒ mesmo finding (sem trabalho redundante). */
export function findingHash(kind: string, subject: string, detail: string): string {
  return shaOf({ kind, subject: subject.trim().toLowerCase(), detail: detail.trim().toLowerCase() });
}

export interface EvolutionCycleStore {
  readonly backend: "memory" | "drizzle";
  available(): Promise<boolean>;
  create(userId: string, opts: { trigger: string; baseHeadSha?: string | null }): Promise<EvolutionCycleRecord>;
  get(userId: string, cycleId: string): Promise<EvolutionCycleRecord | null>;
  latestRunning(userId: string): Promise<EvolutionCycleRecord | null>;
  latestCompleted(userId: string): Promise<EvolutionCycleRecord | null>;
  /** Append com dedup por hash nos findings. */
  appendFindings(userId: string, cycleId: string, findings: readonly Omit<EvolutionFinding, "id" | "hash" | "createdAt">[]): Promise<{ added: number; duplicates: number }>;
  appendDecisions(userId: string, cycleId: string, decisions: readonly Omit<EvolutionDecision, "id" | "createdAt">[]): Promise<void>;
  appendResults(userId: string, cycleId: string, results: readonly Omit<EvolutionResult, "id" | "createdAt">[]): Promise<void>;
  setStep(userId: string, cycleId: string, step: number): Promise<void>;
  setReport(userId: string, cycleId: string, report: string, missionId?: string | null): Promise<void>;
  finish(userId: string, cycleId: string, status: EvolutionCycleTerminalStatus): Promise<void>;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function createMemoryEvolutionCycleStore(): EvolutionCycleStore {
  const rows = new Map<string, EvolutionCycleRecord>();
  let seq = 0;
  const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

  const store: EvolutionCycleStore = {
    backend: "memory" as const,
    async available() {
      return true;
    },
    async create(userId, opts) {
      const rec: EvolutionCycleRecord = {
        id: uid("cycle"),
        userId,
        status: "running",
        step: 1,
        trigger: opts.trigger,
        baseHeadSha: opts.baseHeadSha ?? null,
        findings: [],
        decisions: [],
        results: [],
        report: null,
        missionId: null,
        startedAt: nowIso(),
        updatedAt: nowIso(),
        completedAt: null,
      };
      rows.set(rec.id, rec);
      return rec;
    },
    async get(userId, cycleId) {
      const rec = rows.get(cycleId);
      return rec && rec.userId === userId ? rec : null;
    },
    async latestRunning(userId) {
      const all = [...rows.values()].filter((r) => r.userId === userId && r.status === "running");
      all.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      return all[0] ?? null;
    },
    async latestCompleted(userId) {
      const all = [...rows.values()].filter((r) => r.userId === userId && r.status !== "running");
      all.sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
      return all[0] ?? null;
    },
    async appendFindings(userId, cycleId, findings) {
      const rec = rows.get(cycleId);
      if (!rec || rec.userId !== userId) return { added: 0, duplicates: 0 };
      let added = 0;
      let duplicates = 0;
      const existing = new Set(rec.findings.map((f) => f.hash));
      for (const f of findings) {
        const hash = findingHash(f.kind, f.subject, f.detail);
        if (existing.has(hash)) {
          duplicates++;
          continue;
        }
        existing.add(hash);
        rec.findings.push({ ...f, id: uid("find"), hash, createdAt: nowIso() });
        added++;
      }
      rec.updatedAt = nowIso();
      return { added, duplicates };
    },
    async appendDecisions(userId, cycleId, decisions) {
      const rec = rows.get(cycleId);
      if (!rec || rec.userId !== userId) return;
      for (const d of decisions) {
        rec.decisions.push({ ...d, id: uid("dec"), createdAt: nowIso() });
      }
      rec.updatedAt = nowIso();
    },
    async appendResults(userId, cycleId, results) {
      const rec = rows.get(cycleId);
      if (!rec || rec.userId !== userId) return;
      for (const r of results) {
        rec.results.push({ ...r, id: uid("res"), createdAt: nowIso() });
      }
      rec.updatedAt = nowIso();
    },
    async setStep(userId, cycleId, step) {
      const rec = rows.get(cycleId);
      if (!rec || rec.userId !== userId) return;
      rec.step = step;
      rec.updatedAt = nowIso();
    },
    async setReport(userId, cycleId, report, missionId) {
      const rec = rows.get(cycleId);
      if (!rec || rec.userId !== userId) return;
      rec.report = report;
      if (missionId !== undefined) rec.missionId = missionId;
      rec.updatedAt = nowIso();
    },
    async finish(userId, cycleId, status) {
      const rec = rows.get(cycleId);
      if (!rec || rec.userId !== userId) return;
      rec.status = status;
      rec.completedAt = nowIso();
      rec.updatedAt = nowIso();
    },
  };
  return store;
}

type DrizzleCycleRow = typeof evolutionCycles.$inferSelect;

function toRecord(row: DrizzleCycleRow): EvolutionCycleRecord {
  return {
    id: row.id,
    userId: row.userId,
    status: (row.status as EvolutionCycleRecord["status"]) ?? "running",
    step: row.step,
    trigger: row.trigger,
    baseHeadSha: row.baseHeadSha,
    findings: Array.isArray(row.findings) ? (row.findings as EvolutionFinding[]) : [],
    decisions: Array.isArray(row.decisions) ? (row.decisions as EvolutionDecision[]) : [],
    results: Array.isArray(row.results) ? (row.results as EvolutionResult[]) : [],
    report: row.report,
    missionId: row.missionId,
    startedAt: row.startedAt instanceof Date ? row.startedAt.toISOString() : String(row.startedAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    completedAt: row.completedAt instanceof Date ? row.completedAt.toISOString() : row.completedAt ? String(row.completedAt) : null,
  };
}

export function createDrizzleEvolutionCycleStore(): EvolutionCycleStore {
  const uid = () => crypto.randomUUID();

  async function loadAndWrite(
    userId: string,
    cycleId: string,
    mutate: (rec: EvolutionCycleRecord) => void
  ): Promise<void> {
    const db = getDb();
    const rows = await db
      .select()
      .from(evolutionCycles)
      .where(and(eq(evolutionCycles.id, cycleId), eq(evolutionCycles.userId, userId)))
      .limit(1);
    if (!rows[0]) return;
    const rec = toRecord(rows[0]);
    mutate(rec);
    await db
      .update(evolutionCycles)
      .set({
        step: rec.step,
        findings: rec.findings,
        decisions: rec.decisions,
        results: rec.results,
        report: rec.report,
        missionId: rec.missionId,
        status: rec.status,
        updatedAt: new Date(),
        completedAt: rec.completedAt ? new Date(rec.completedAt) : null,
      })
      .where(and(eq(evolutionCycles.id, cycleId), eq(evolutionCycles.userId, userId)));
  }

  return {
    backend: "drizzle",
    async available() {
      try {
        await getDb().select({ probe: evolutionCycles.id }).from(evolutionCycles).limit(1);
        return true;
      } catch {
        return false;
      }
    },
    async create(userId, opts) {
      const db = getDb();
      const [row] = await db
        .insert(evolutionCycles)
        .values({
          userId,
          status: "running",
          step: 1,
          trigger: opts.trigger,
          baseHeadSha: opts.baseHeadSha ?? null,
        })
        .returning();
      return toRecord(row);
    },
    async get(userId, cycleId) {
      const rows = await getDb()
        .select()
        .from(evolutionCycles)
        .where(and(eq(evolutionCycles.id, cycleId), eq(evolutionCycles.userId, userId)))
        .limit(1);
      return rows[0] ? toRecord(rows[0]) : null;
    },
    async latestRunning(userId) {
      const rows = await getDb()
        .select()
        .from(evolutionCycles)
        .where(and(eq(evolutionCycles.userId, userId), eq(evolutionCycles.status, "running")))
        .orderBy(desc(evolutionCycles.startedAt))
        .limit(1);
      return rows[0] ? toRecord(rows[0]) : null;
    },
    async latestCompleted(userId) {
      const rows = await getDb()
        .select()
        .from(evolutionCycles)
        .where(
          and(
            eq(evolutionCycles.userId, userId),
            inArray(evolutionCycles.status, [
              "succeeded",
              "failed",
              "superseded",
              "blocked",
              "deferred",
              "escalated",
            ])
          )
        )
        .orderBy(desc(evolutionCycles.completedAt))
        .limit(1);
      return rows[0] ? toRecord(rows[0]) : null;
    },
    async appendFindings(userId, cycleId, findings) {
      let added = 0;
      let duplicates = 0;
      await loadAndWrite(userId, cycleId, (rec) => {
        const existing = new Set(rec.findings.map((f) => f.hash));
        for (const f of findings) {
          const hash = findingHash(f.kind, f.subject, f.detail);
          if (existing.has(hash)) {
            duplicates++;
            continue;
          }
          existing.add(hash);
          rec.findings.push({ ...f, id: uid(), hash, createdAt: nowIso() });
          added++;
        }
      });
      return { added, duplicates };
    },
    async appendDecisions(userId, cycleId, decisions) {
      await loadAndWrite(userId, cycleId, (rec) => {
        for (const d of decisions) rec.decisions.push({ ...d, id: uid(), createdAt: nowIso() });
      });
    },
    async appendResults(userId, cycleId, results) {
      await loadAndWrite(userId, cycleId, (rec) => {
        for (const r of results) rec.results.push({ ...r, id: uid(), createdAt: nowIso() });
      });
    },
    async setStep(userId, cycleId, step) {
      await loadAndWrite(userId, cycleId, (rec) => {
        rec.step = step;
      });
    },
    async setReport(userId, cycleId, report, missionId) {
      await loadAndWrite(userId, cycleId, (rec) => {
        rec.report = report;
        if (missionId !== undefined) rec.missionId = missionId;
      });
    },
    async finish(userId, cycleId, status) {
      await loadAndWrite(userId, cycleId, (rec) => {
        rec.status = status;
        rec.completedAt = nowIso();
      });
    },
  };
}
