/**
 * Persistência da supervisão auditável e da distribuição justa do cron
 * (`supervision_actions`, `cron_cursors` — migration 0045).
 */

import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { cronCursors, supervisionActions } from "@plutao/db";
import { getDb } from "@/lib/db";

export type SupervisionCause =
  | "code_error"
  | "tool_failure"
  | "permission_denied"
  | "environment"
  | "agent_limitation"
  | "unknown";

export type SupervisionActionRecord = {
  id: string;
  userId: string;
  missionId: string;
  attempt: number;
  decision: "monitor" | "redelegate" | "escalate" | "defer";
  cause: SupervisionCause | null;
  errorSummary: string | null;
  targetBotId: string | null;
  reason: string | null;
  createdAt: string;
};

export type SupervisionActionInput = Omit<SupervisionActionRecord, "id" | "createdAt" | "userId">;

export interface SupervisionActionStore {
  readonly backend: "memory" | "drizzle";
  available(): Promise<boolean>;
  record(userId: string, action: SupervisionActionInput): Promise<void>;
  listByMission(userId: string, missionId: string): Promise<SupervisionActionRecord[]>;
}

export interface CronCursorStore {
  readonly backend: "memory" | "drizzle";
  available(): Promise<boolean>;
  /**
   * Usuários elegíveis em ordem de MENOS recentemente processados primeiro
   * (rotação justa — sem starvation dos últimos da lista).
   */
  pickDueUsers(eligibleUserIds: readonly string[], limit: number): Promise<string[]>;
  /**
   * Aquisição ATÔMICA de execução (lease). Só um chamador consegue adquirir
   * por vez; lease expirado é recuperável. false = usuário já em execução.
   */
  tryAcquire(userId: string, leaseMs: number, owner?: string | null): Promise<boolean>;
  /**
   * Libera o lease ao fim da execução (o cursor de fairness permanece).
   * Com `owner`, SÓ libera se o lease pertencer a esse dono — um chamador
   * antigo (lease já expirado e readquirido por outro) não consegue liberar
   * o lease do dono atual. Sem `owner`, mantém comportamento anterior.
   */
  release(userId: string, owner?: string | null): Promise<void>;
  touch(userId: string, cycleId?: string | null): Promise<void>;
  lastRunAt(userId: string): Promise<Date | null>;
}

/**
 * Rotação de fallback em memória quando o cursor PERSISTIDO está
 * indisponível — best-effort SEM garantias de exclusão mútua entre
 * processos; o chamador DEVE reportar a degradação ao usuário.
 */
export function pickFallbackUsers(eligibleUserIds: readonly string[], limit: number): string[] {
  const sorted = [...eligibleUserIds].sort((a, b) => {
    const ta = fallbackRotation.get(a) ?? 0;
    const tb = fallbackRotation.get(b) ?? 0;
    return ta - tb;
  });
  const picked = sorted.slice(0, Math.max(0, limit));
  fallbackRotationSeq += 1;
  for (const userId of picked) fallbackRotation.set(userId, fallbackRotationSeq);
  return picked;
}
const fallbackRotation = new Map<string, number>();
let fallbackRotationSeq = 0;

export function classifyFailureCause(errorText: string): SupervisionCause {
  const t = String(errorText ?? "").toLowerCase();
  if (/permission|unauthorized|forbidden|403|401|gate|autoriza/.test(t)) return "permission_denied";
  if (/timeout|econn|enotfound|dns|network|fetch failed|socket/.test(t)) return "environment";
  if (/tool|capability|blocked|fail-closed|recusad/.test(t)) return "tool_failure";
  if (/typeerror|syntaxerror|null is not|undefined is not|cannot read|assertion|expect/.test(t)) return "code_error";
  if (/model|provider|rate limit|quota|429|500|503/.test(t)) return "environment";
  if (/objective|invalid|input|valida/.test(t)) return "agent_limitation";
  return "unknown";
}

export function createMemorySupervisionActionStore(): SupervisionActionStore {
  const rows: SupervisionActionRecord[] = [];
  let seq = 0;
  return {
    backend: "memory",
    async available() {
      return true;
    },
    async record(userId, action) {
      const attempt = rows.filter((r) => r.userId === userId && r.missionId === action.missionId).length + 1;
      rows.push({ userId, ...action, attempt, id: `sup-${(seq++).toString(36)}`, createdAt: new Date().toISOString() });
    },
    async listByMission(userId, missionId) {
      return rows
        .filter((r) => r.userId === userId && r.missionId === missionId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
  };
}

export function createDrizzleSupervisionActionStore(): SupervisionActionStore {
  const db = () => getDb();
  return {
    backend: "drizzle",
    async available() {
      try {
        await db().select({ probe: supervisionActions.id }).from(supervisionActions).limit(1);
        return true;
      } catch {
        return false;
      }
    },
    async record(userId, action) {
      const prior = await db()
        .select({ attempt: supervisionActions.attempt })
        .from(supervisionActions)
        .where(and(eq(supervisionActions.userId, userId), eq(supervisionActions.missionId, action.missionId)))
        .orderBy(desc(supervisionActions.attempt))
        .limit(1);
      await db().insert(supervisionActions).values({
        userId,
        missionId: action.missionId,
        attempt: (prior[0]?.attempt ?? 0) + 1,
        decision: action.decision,
        cause: action.cause,
        errorSummary: action.errorSummary,
        targetBotId: action.targetBotId,
        reason: action.reason,
      });
    },
    async listByMission(userId, missionId) {
      const rows = await db()
        .select()
        .from(supervisionActions)
        .where(and(eq(supervisionActions.userId, userId), eq(supervisionActions.missionId, missionId)))
        .orderBy(asc(supervisionActions.createdAt));
      return rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        missionId: row.missionId,
        attempt: row.attempt,
        decision: row.decision as SupervisionActionRecord["decision"],
        cause: (row.cause as SupervisionCause | null) ?? null,
        errorSummary: row.errorSummary,
        targetBotId: row.targetBotId,
        reason: row.reason,
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      }));
    },
  };
}

export function createMemoryCronCursorStore(): CronCursorStore {
  const lastRun = new Map<string, { at: Date; cycleId: string | null }>();
  const leases = new Map<string, { until: number; owner: string | null }>();
  return {
    backend: "memory",
    async available() {
      return true;
    },
    async pickDueUsers(eligibleUserIds, limit) {
      const sorted = [...eligibleUserIds].sort((a, b) => {
        const ta = lastRun.get(a)?.at?.getTime() ?? 0;
        const tb = lastRun.get(b)?.at?.getTime() ?? 0;
        return ta - tb;
      });
      return sorted.slice(0, Math.max(0, limit));
    },
    async tryAcquire(userId, leaseMs, owner = null) {
      const nowMs = Date.now();
      const lease = leases.get(userId);
      if (lease && lease.until > nowMs) return false;
      leases.set(userId, { until: nowMs + leaseMs, owner });
      return true;
    },
    async release(userId, owner) {
      if (owner === undefined) {
        leases.delete(userId);
        return;
      }
      const lease = leases.get(userId);
      if (lease && lease.owner === owner) leases.delete(userId);
    },
    async touch(userId, cycleId) {
      lastRun.set(userId, { at: new Date(), cycleId: cycleId ?? lastRun.get(userId)?.cycleId ?? null });
    },
    async lastRunAt(userId) {
      return lastRun.get(userId)?.at ?? null;
    },
  };
}

export function createDrizzleCronCursorStore(): CronCursorStore {
  const db = () => getDb();
  return {
    backend: "drizzle",
    async available() {
      try {
        await db().select({ probe: cronCursors.id }).from(cronCursors).limit(1);
        return true;
      } catch {
        return false;
      }
    },
    async pickDueUsers(eligibleUserIds, limit) {
      if (eligibleUserIds.length === 0) return [];
      const rows = await db()
        .select({ userId: cronCursors.userId, lastRunAt: cronCursors.lastRunAt })
        .from(cronCursors)
        .where(inArray(cronCursors.userId, eligibleUserIds as [string, ...string[]]));
      const byUser = new Map(rows.map((r) => [r.userId, r.lastRunAt]));
      return [...eligibleUserIds]
        .sort((a, b) => (byUser.get(a)?.getTime() ?? 0) - (byUser.get(b)?.getTime() ?? 0))
        .slice(0, Math.max(0, limit));
    },
    async touch(userId, cycleId) {
      await db()
        .insert(cronCursors)
        .values({ userId, lastRunAt: new Date(), lastCycleId: cycleId ?? null, runs: 1 })
        .onConflictDoUpdate({
          target: cronCursors.userId,
          set: {
            lastRunAt: new Date(),
            lastCycleId: cycleId ?? undefined,
            runs: (await db()
              .select({ runs: cronCursors.runs })
              .from(cronCursors)
              .where(eq(cronCursors.userId, userId))
              .limit(1).then((r) => (r[0]?.runs ?? 0) + 1)),
            updatedAt: new Date(),
          },
        });
    },
    /**
     * Aquisição ATÔMICA via UPDATE condicional no banco: apenas UM chamador
     * vê o UPDATE afetar a linha (lease ausente ou expirado). Recuperação
     * automática: lease vencido pode ser adquirido por novo chamador.
     */
    async tryAcquire(userId, leaseMs, owner = null) {
      try {
        const updated = await db()
          .insert(cronCursors)
          .values({
            userId,
            lastRunAt: new Date(),
            leaseUntil: new Date(Date.now() + leaseMs),
            leaseOwner: owner,
            runs: 1,
          })
          .onConflictDoUpdate({
            target: cronCursors.userId,
            set: {
              lastRunAt: new Date(),
              leaseUntil: new Date(Date.now() + leaseMs),
              leaseOwner: owner,
              updatedAt: new Date(),
            },
            setWhere: sql`(${cronCursors.leaseUntil} IS NULL OR ${cronCursors.leaseUntil} < now())`,
          })
          .returning({ id: cronCursors.id, leaseOwner: cronCursors.leaseOwner });
        return updated.length > 0 && updated[0].leaseOwner === owner;
      } catch {
        return false;
      }
    },
    async release(userId, owner) {
      try {
        await db()
          .update(cronCursors)
          .set({ leaseUntil: null, leaseOwner: null, updatedAt: new Date() })
          .where(
            owner
              ? and(eq(cronCursors.userId, userId), eq(cronCursors.leaseOwner, owner))
              : eq(cronCursors.userId, userId)
          );
      } catch {
        // lease expira por si só — sem quebrar o fluxo
      }
    },
    async lastRunAt(userId) {
      const rows = await db()
        .select({ lastRunAt: cronCursors.lastRunAt })
        .from(cronCursors)
        .where(eq(cronCursors.userId, userId))
        .limit(1);
      return rows[0]?.lastRunAt instanceof Date ? rows[0].lastRunAt : rows[0]?.lastRunAt ? new Date(String(rows[0].lastRunAt)) : null;
    },
  };
}
