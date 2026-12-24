import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { BOT_KIND, serializeBotToolIds } from "@/lib/bots/constants";
import { createBotForUser } from "@/lib/bots/createBot";
import { parseBotTools } from "@/lib/bots/context";
import { deriveBotToolSummary } from "@/lib/bots/toolSummary";
import { getBotStatuses } from "@/lib/bots/status";

export const runtime = "nodejs";

type BotListRow = {
  id: string;
  name: string;
  description: string | null;
  avatar: string | null;
  avatarUrl: string | null;
  handle: string | null;
  autonomyLevel: string;
  tools: unknown;
  model: string | null;
  memoryEnabled: boolean;
  welcomeMessage: string | null;
  isFavorite: boolean;
  isArchived: boolean;
  status: string;
  createdAt: Date | null;
  updatedAt: Date | null;
};

function toListItem(row: BotListRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    avatar: row.avatar,
    avatarUrl: row.avatarUrl,
    handle: row.handle,
    autonomyLevel: row.autonomyLevel,
    tools: serializeBotToolIds(row.tools),
    // Ferramentas reais (allowlist + executor do Bot Loja): /bots não
    // mostra "Somente conversa" para bot que executa de verdade.
    toolSummary: deriveBotToolSummary(row),
    model: row.model,
    memoryEnabled: row.memoryEnabled,
    welcomeMessage: row.welcomeMessage,
    isFavorite: row.isFavorite,
    isArchived: row.isArchived,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * GET /api/bots?q=&archived=all|only|none
 * Lista SOMENTE os bots do usuário autenticado (isolamento por userId).
 */
export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  try {
    const { searchParams } = new URL(req.url);
    const query = (searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 80);
    const archivedFilter = searchParams.get("archived") ?? "all";

    const rows = await getDb()
      .select({
        id: agents.id,
        name: agents.name,
        description: agents.description,
        avatar: agents.avatar,
        avatarUrl: agents.avatarUrl,
        handle: agents.handle,
        autonomyLevel: agents.autonomyLevel,
        tools: agents.tools,
        model: agents.model,
        memoryEnabled: agents.memoryEnabled,
        welcomeMessage: agents.welcomeMessage,
        isFavorite: agents.isFavorite,
        isArchived: agents.isArchived,
        status: agents.status,
        createdAt: agents.createdAt,
        updatedAt: agents.updatedAt,
      })
      .from(agents)
      .where(and(eq(agents.userId, user.id), eq(agents.kind, BOT_KIND)))
      .orderBy(desc(agents.isFavorite), desc(agents.updatedAt));

    const bots = (rows as BotListRow[])
      .filter((row) =>
        archivedFilter === "only" ? row.isArchived : archivedFilter === "none" ? !row.isArchived : true
      )
      .filter((row) => {
        if (!query) return true;
        const haystack = `${row.name} ${row.description ?? ""}`.toLowerCase();
        return haystack.includes(query);
      })
      .map(toListItem);

    if (searchParams.get("withStatus") === "1") {
      const statuses = await getBotStatuses(
        bots.map((bot) => bot.id),
        user.id
      );
      return NextResponse.json({
        bots: bots.map((bot) => ({ ...bot, operationalStatus: statuses.get(bot.id) ?? null })),
      });
    }

    return NextResponse.json({ bots });
  } catch (err) {
    console.error("[GET /api/bots]", err);
    return NextResponse.json({ error: "Erro ao buscar bots." }, { status: 500 });
  }
}

/** POST /api/bots — cria um bot personalizado independente do Nix. */
export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  try {
    const body = await req.json().catch(() => null);
    // Criação compartilhada com o gate do chat (lib/bots/createBot):
    // validação 400, limite 403 e sucesso 201 idênticos aos de antes.
    const result = await createBotForUser(user.id, body);
    if (!result.ok) {
      return NextResponse.json(
        result.field ? { error: result.error, field: result.field } : { error: result.error },
        { status: result.status }
      );
    }
    return NextResponse.json({ bot: result.bot }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/bots]", err);
    return NextResponse.json({ error: "Erro ao criar bot." }, { status: 500 });
  }
}
