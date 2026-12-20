import { NextRequest, NextResponse } from "next/server";
import { and, eq, desc } from "drizzle-orm";
import { agents, conversations, projects, runGates, runs } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getAuthOrGuestUser } from "@/lib/auth/session";
import { sanitizeTitle } from "@/lib/security/sanitize";
import { getOwnedProject } from "@/lib/missions/ownership";
import { loadOwnedBot } from "@/lib/bots/context";

export const runtime = "nodejs";

export async function GET() {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  try {
    const db = getDb();
    const rows = await db
      .select({
        id: conversations.id,
        userId: conversations.userId,
        title: conversations.title,
        isPinned: conversations.isPinned,
        projectId: conversations.projectId,
        projectName: projects.name,
        botId: conversations.botId,
        // Nome/avatar do bot para o cabeçalho e o filtro do histórico.
        // O join exige o mesmo dono: um bot de outro usuário nunca vaza aqui.
        botName: agents.name,
        botAvatar: agents.avatar,
        // Conversa esperando login é encontrável no histórico (Fatia C).
        waitingGateId: runGates.id,
        shareToken: conversations.shareToken,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
      })
      .from(conversations)
      .leftJoin(projects, and(eq(conversations.projectId, projects.id), eq(projects.userId, user.id)))
      .leftJoin(agents, and(eq(conversations.botId, agents.id), eq(agents.userId, user.id)))
      .leftJoin(
        runs,
        and(eq(runs.conversationId, conversations.id), eq(runs.userId, user.id))
      )
      .leftJoin(
        runGates,
        and(eq(runGates.runId, runs.id), eq(runGates.status, "pending"))
      )
      .where(eq(conversations.userId, user.id))
      .orderBy(desc(conversations.updatedAt));

    const byId = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const existing = byId.get(row.id);
      if (!existing || (row.waitingGateId && !existing.waitingGateId)) {
        byId.set(row.id, row);
      }
    }
    const conversationsOut = [...byId.values()].map(({ waitingGateId, ...row }) => ({
      ...row,
      waitingLogin: Boolean(waitingGateId),
    }));
    return NextResponse.json({ conversations: conversationsOut });
  } catch (err) {
    console.error("[GET /api/conversations]", err);
    return NextResponse.json({ error: "Erro ao buscar conversas" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getAuthOrGuestUser().catch(() => null);
  if (!user) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    // H3 — título visível via MCP: sanitizado contra segredos e quebras.
    const title =
      typeof body.title === "string" && body.title.trim()
        ? sanitizeTitle(body.title.trim().slice(0, 200)) || "Nova conversa"
        : "Nova conversa";
    const projectId = typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;

    if (projectId && !(await getOwnedProject(projectId, user.id))) {
      return NextResponse.json({ error: "Projeto não encontrado" }, { status: 404 });
    }

    // Bot opcional: só o dono pode vincular. Sem botId a conversa é do Nix.
    const rawBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : null;
    let botId: string | null = null;
    if (rawBotId) {
      const bot = await loadOwnedBot(rawBotId, user.id);
      if (!bot) {
        return NextResponse.json({ error: "Bot não encontrado" }, { status: 404 });
      }
      botId = bot.id;
    }

    const db = getDb();
    const now = new Date();
    const inserted = await db
      .insert(conversations)
      .values({
        userId: user.id,
        title,
        projectId,
        botId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return NextResponse.json({ conversation: inserted[0] });
  } catch (err) {
    console.error("[POST /api/conversations]", err);
    return NextResponse.json({ error: "Erro ao criar conversa" }, { status: 500 });
  }
}
