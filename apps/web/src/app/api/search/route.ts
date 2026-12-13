import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ilike, or } from "drizzle-orm";
import { agents, conversations, missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { BOT_KIND } from "@/lib/bots/constants";

export const runtime = "nodejs";

/**
 * GET /api/search?q= — busca global autenticada (fatia 1 da frente de UX).
 * Acha missão, bot e conversa DO PRÓPRIO usuário. Páginas são filtradas
 * no cliente a partir do modelo de navegação. Sem q, devolve os recentes.
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 80);
  const pattern = q ? `%${q.replace(/[%_\\]/g, "\\$&")}%` : null;

  try {
    const db = getDb();
    const [missionRows, botRows, conversationRows] = await Promise.all([
      db
        .select({ id: missions.id, objective: missions.objective, status: missions.currentState })
        .from(missions)
        .where(
          pattern
            ? and(eq(missions.userId, user.id), ilike(missions.objective, pattern))
            : eq(missions.userId, user.id),
        )
        .orderBy(desc(missions.createdAt))
        .limit(6),
      db
        .select({ id: agents.id, name: agents.name, description: agents.description })
        .from(agents)
        .where(
          pattern
            ? and(
                eq(agents.userId, user.id),
                eq(agents.kind, BOT_KIND),
                or(ilike(agents.name, pattern), ilike(agents.description, pattern)),
              )
            : and(eq(agents.userId, user.id), eq(agents.kind, BOT_KIND)),
        )
        .orderBy(desc(agents.updatedAt))
        .limit(6),
      db
        .select({ id: conversations.id, title: conversations.title })
        .from(conversations)
        .where(
          pattern
            ? and(eq(conversations.userId, user.id), ilike(conversations.title, pattern))
            : eq(conversations.userId, user.id),
        )
        .orderBy(desc(conversations.updatedAt))
        .limit(6),
    ]);

    return NextResponse.json({
      missions: missionRows.map((row) => ({
        id: row.id,
        title: row.objective,
        subtitle: `Missão · ${row.status}`,
        href: `/cockpit/missions/${row.id}`,
      })),
      bots: botRows.map((row) => ({
        id: row.id,
        title: row.name,
        subtitle: row.description ?? "Bot",
        href: `/bots/${row.id}`,
      })),
      conversations: conversationRows.map((row) => ({
        id: row.id,
        title: row.title,
        subtitle: "Conversa",
        href: `/chat?conversation=${row.id}`,
      })),
    });
  } catch (e) {
    console.error("[search GET]", e);
    return NextResponse.json({ error: "Falha na busca" }, { status: 500 });
  }
}
