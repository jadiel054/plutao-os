/**
 * Persistência da supervisão auditável e da distribuição justa do cron
 * (`supervision_actions`, `cron_cursors` — migration 0045).
 */

import { and, asc, desc, eq, inArray } from "drizzle-orm";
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
  touch(userId: string, cycleId?: string | null): Promise<void>;
  lastRunAt(userId: string): Promise<Date | null>;
}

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
