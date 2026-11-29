/**
 * Status operacional do bot (0037).
 *
 * Derivado EXCLUSIVAMENTE de dados persistidos (missões do bot, gates pendentes
 * do usuário e rede interna) — nenhum estado simulado. Usado pelo hub, pelo
 * ambiente do bot e pelas tools `bots.status`.
 */

import { and, desc, eq, count } from "drizzle-orm";
import { botMessages, missions } from "@plutao/db";
import { getDb } from "@/lib/db";

export type BotOperationalStatus = {
  botId: string;
  /** "busy" quando há missão RUNNING; "available" caso contrário. */
  availability: "busy" | "available";
  runningMissions: number;
  pendingApprovalMissions: number;
  failedMissions: number;
  completedMissions: number;
  totalMissions: number;
  lastReport: {
    id: string;
    body: string;
    missionId: string | null;
    createdAt: Date | null;
  } | null;
};

const RUNNING_MISSION_STATES = new Set(["RUNNING", "EXECUTING", "IN_PROGRESS"]);

export async function getBotOperationalStatus(
  botId: string,
  userId: string
): Promise<BotOperationalStatus> {
  const empty: BotOperationalStatus = {
    botId,
    availability: "available",
    runningMissions: 0,
    pendingApprovalMissions: 0,
    failedMissions: 0,
    completedMissions: 0,
    totalMissions: 0,
    lastReport: null,
  };
  try {
    const rows = await getDb()
      .select({
        id: missions.id,
        status: missions.status,
        currentState: missions.currentState,
        updatedAt: missions.updatedAt,
      })
      .from(missions)
      .where(and(eq(missions.botId, botId), eq(missions.userId, userId)))
      .orderBy(desc(missions.updatedAt))
      .limit(100);

    let running = 0;
    let failed = 0;
    let completed = 0;
    for (const row of rows) {
      const state = String(row.currentState ?? row.status ?? "").toUpperCase();
      if (RUNNING_MISSION_STATES.has(state)) running += 1;
      else if (state === "FAILED") failed += 1;
      else if (state === "COMPLETED") completed += 1;
    }

    const reports = await getDb()
      .select({
        id: botMessages.id,
        body: botMessages.body,
        missionId: botMessages.missionId,
        createdAt: botMessages.createdAt,
      })
      .from(botMessages)
      .where(
        and(
          eq(botMessages.userId, userId),
          eq(botMessages.senderId, botId),
          eq(botMessages.kind, "report")
        )
      )
      .orderBy(desc(botMessages.createdAt))
      .limit(1);

    return {
      botId,
      availability: running > 0 ? "busy" : "available",
      runningMissions: running,
      pendingApprovalMissions: 0,
      failedMissions: failed,
      completedMissions: completed,
      totalMissions: rows.length,
      lastReport: reports[0] ?? null,
    };
  } catch (err) {
    console.error("[bots/status] falhou", err);
    return empty;
  }
}

/** Status agregado de vários bots (hub) — uma consulta por bot, limitado. */
export async function getBotStatuses(
  botIds: readonly string[],
  userId: string
): Promise<Map<string, BotOperationalStatus>> {
  const map = new Map<string, BotOperationalStatus>();
  for (const botId of botIds.slice(0, 100)) {
    map.set(botId, await getBotOperationalStatus(botId, userId));
  }
  return map;
}

/** Total de missões do bot (helper barato para visão geral). */
export async function countBotMissions(botId: string, userId: string): Promise<number> {
  try {
    const rows = await getDb()
      .select({ total: count() })
      .from(missions)
      .where(and(eq(missions.botId, botId), eq(missions.userId, userId)));
    return Number(rows[0]?.total ?? 0);
  } catch {
    return 0;
  }
}
