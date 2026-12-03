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
 *  - a conversa de chat mais recente do bot (dono da sessão de computador);
 *  - a view durável da sessão de computador DESSA conversa (control plane
 *    persistido em `computer_sessions` — reutiliza a infraestrutura existente);
 *  - a missão em execução (id, objetivo, papel da delegação, pai);
 *  - contagem de submissões ativas (dependências) e do workspace.
 *
 * Isolamento: bot precisa pertencer ao usuário (404 para terceiros). A sessão
 * é consultada SEMPRE com o userId da sessão — um bot nunca vê a sessão de
 * outro usuário. Quando a sessão está viva em OUTRA conversa (limite atual do
 * control plane: 1 sessão viva por usuário), o campo `activeElsewhere`
 * comunicará isso honestamente — a UI NUNCA inventa atividade.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  try {
    // Conversa de chat do bot (a mais recente) — é por conversa que a sessão
    // de computador existe hoje (infra atual). Sem conversa, não há sessão.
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

    let session: Awaited<ReturnType<typeof computerSessions.durableView>> | null = null;
    let sessionError: string | null = null;
    if (chat) {
      try {
        session = await computerSessions.durableView(chat.id, user.id);
      } catch (err) {
        console.error("[api/bots/monitor] sessão indisponível", err);
        sessionError = "SESSION_LOOKUP_FAILED";
      }
    }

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
              activeElsewhere: session.activeElsewhere,
              unitsUsed: session.unitsUsed,
              unitsBudget: session.unitsBudget,
              error: session.error,
              persist: session.persist,
              // URL do stream REAL de tela — só quando a sessão está viva AQUI.
              streamUrl:
                session.status === "ready" || session.status === "reconnecting"
                  ? `/api/computer/${encodeURIComponent(chat!.id)}/screen/stream`
                  : null,
              sessionUrl: `/api/computer/${encodeURIComponent(chat!.id)}/session`,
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
