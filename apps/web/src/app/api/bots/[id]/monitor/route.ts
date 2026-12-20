import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { conversations } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { computerSessions } from "@/lib/computer/sessionManager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RUNNING_STATES = new Set(["RUNNING", "EXECUTING", "IN_PROGRESS"]);

/**
 * GET /api/bots/:id/monitor — estado REAL do "computador" do bot na sala.
 *
 * Sem simulação: devolve
 *  - a sessão de computador identificada PELO BOT (0041:
 *    `computer_sessions.bot_id`, exclusividade por usuário+bot garantida
 *    no PostgreSQL — não pela "conversa mais recente");
 *  - a conversa de chat do bot (contexto de chat da sala);
 *  - a missão em execução (id, objetivo, papel da delegação, pai);
 *  - as missões-filhas da missão corrente (árvore de delegação 0040).
 *
 * Isolamento: bot precisa pertencer ao usuário (404 para terceiros). A sessão
 * é consultada SEMPRE com o userId da sessão — um bot nunca vê a sessão de
 * outro usuário ou de outro bot. A UI NUNCA inventa atividade.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  try {
    // Conversa de chat do bot (contexto da sala). A sessão de computador
    // NÃO depende dela: é identificada pelo bot (0041).
    const chatRows = await getDb()
      .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
      .from(conversations)
      .where(and(eq(conversations.botId, id), eq(conversations.userId, user.id)))
      .orderBy(desc(conversations.updatedAt))
      .limit(1);
    const chat = chatRows[0] ?? null;

    // Missão corrente do bot (estados reais do runtime durável).
    const { missions } = await import("@plutao/db");
    const missionRows = await getDb()
      .select({
        id: missions.id,
        objective: missions.objective,
        status: missions.status,
        currentState: missions.currentState,
        delegationRole: missions.delegationRole,
        parentMissionId: missions.parentMissionId,
        updatedAt: missions.updatedAt,
      })
      .from(missions)
      .where(and(eq(missions.botId, id), eq(missions.userId, user.id)))
      .orderBy(desc(missions.updatedAt))
      .limit(50);
    const running = missionRows.find((row) =>
      RUNNING_STATES.has(String(row.currentState ?? row.status).toUpperCase())
    );

    // 0041 — o computador é identificado PELO BOT: a exclusividade é por
    // (usuário, bot) no PostgreSQL; a sessão não é "da conversa mais recente".
    let session: Awaited<ReturnType<typeof computerSessions.durableViewForBot>> | null = null;
    let sessionError: string | null = null;
    try {
      session = await computerSessions.durableViewForBot(user.id, id);
    } catch (err) {
      console.error("[api/bots/monitor] sessão indisponível", err);
      sessionError = "SESSION_LOOKUP_FAILED";
    }

    // Árvore de delegação (0040): missões-filhas da missão corrente do bot.
    let childMissions: Array<{
      id: string;
      objective: string;
      currentState: string;
      delegationRole: string | null;
    }> = [];
    if (running) {
      const { listChildMissions } = await import("@/lib/bots/office");
      const children = await listChildMissions(user.id, running.id);
      childMissions = children.map((child) => ({
        id: child.id,
        objective: child.objective,
        currentState: String(child.currentState ?? child.status),
        delegationRole: child.delegationRole,
      }));
    }

    const live =
      session !== null && (session.status === "ready" || session.status === "reconnecting");
    // Conversa da sessão também em "creating": a sala conecta o quadro
    // já na inicialização, na conversa REAL da sessão (não na mais
    // recente do bot, que pode ser outra).
    const conversationId = session?.sessionId
      ? (session.conversationId ?? chat?.id ?? null)
      : null;

    return NextResponse.json(
      {
        bot: { id: bot.id, name: bot.name, isArchived: Boolean(bot.isArchived) || bot.status === "archived" },
        chat: chat
          ? { id: chat.id, title: chat.title, updatedAt: chat.updatedAt }
          : null,
        computer: session
          ? {
              status: session.status,
              controller: session.controller,
              sessionId: session.sessionId,
              conversationId,
              botId: session.botId,
              activeElsewhere: session.activeElsewhere,
              unitsUsed: session.unitsUsed,
              unitsBudget: session.unitsBudget,
              error: session.error,
              persist: session.persist,
              // URL do stream REAL de tela — pela conversa real da sessão,
              // só quando a sessão está viva.
              streamUrl:
                live && conversationId
                  ? `/api/computer/${encodeURIComponent(conversationId)}/screen/stream`
                  : null,
              sessionUrl: conversationId
                ? `/api/computer/${encodeURIComponent(conversationId)}/session`
                : null,
            }
          : null,
        sessionError,
        mission: running
          ? {
              id: running.id,
              objective: running.objective,
              currentState: running.currentState ?? running.status,
              delegationRole: running.delegationRole,
              parentMissionId: running.parentMissionId,
              updatedAt: running.updatedAt,
            }
          : null,
        childMissions,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    console.error("[api/bots/monitor] falhou", err);
    return NextResponse.json(
      { error: "MONITOR_FAILED", message: "Falha ao carregar o monitor do bot." },
      { status: 503 }
    );
  }
}
