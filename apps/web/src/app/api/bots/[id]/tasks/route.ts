import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { missions, tasks } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { getBotOperationalStatus } from "@/lib/bots/status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Tarefas do bot: missões persistidas com `missions.bot_id` + tasks do grafo
 * materializado. Nenhuma fila paralela: o runtime durável existente executa.
 */

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  try {
    const { searchParams } = new URL(req.url);
    const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 25), 1), 100);
    const missionRows = await getDb()
      .select({
        id: missions.id,
        objective: missions.objective,
        status: missions.status,
        currentState: missions.currentState,
        evidence: missions.evidence,
        errors: missions.errors,
        createdAt: missions.createdAt,
        updatedAt: missions.updatedAt,
      })
      .from(missions)
      .where(and(eq(missions.botId, id), eq(missions.userId, user.id)))
      .orderBy(desc(missions.createdAt))
      .limit(limit);

    const missionIds = missionRows.map((row) => row.id);
    const taskRows = missionIds.length
      ? await getDb()
          .select({
            id: tasks.id,
            missionId: tasks.missionId,
            title: tasks.title,
            status: tasks.status,
            startedAt: tasks.startedAt,
            completedAt: tasks.completedAt,
          })
          .from(tasks)
          .where(eq(tasks.missionId, missionIds[0]))
          .limit(50)
      : [];

    const status = await getBotOperationalStatus(id, user.id);

    return NextResponse.json({
      tasks: missionRows.map((row) => ({
        id: row.id,
        objective: row.objective,
        status: row.status,
        currentState: row.currentState,
        evidenceCount: Array.isArray(row.evidence) ? row.evidence.length : 0,
        errorCount: Array.isArray(row.errors) ? row.errors.length : 0,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
      status,
      graphTasks: taskRows,
    });
  } catch (err) {
    console.error("[GET /api/bots/[id]/tasks]", err);
    return NextResponse.json({ error: "Erro ao carregar tarefas." }, { status: 500 });
  }
}
