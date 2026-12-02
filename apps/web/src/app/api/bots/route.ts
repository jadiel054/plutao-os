import { NextRequest, NextResponse } from "next/server";
import { and, count, desc, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { BOT_KIND, BOT_LIMITS } from "@/lib/bots/constants";
import { allocateBotHandle } from "@/lib/bots/handle";
import { parseBotTools } from "@/lib/bots/context";
import { validateBotCreate } from "@/lib/bots/validation";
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
    tools: parseBotTools(row.tools),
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
    const parsed = validateBotCreate(body);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error, field: parsed.field }, { status: 400 });
    }

    const db = getDb();
    const [total] = await db
      .select({ total: count() })
      .from(agents)
      .where(and(eq(agents.userId, user.id), eq(agents.kind, BOT_KIND)));
    if (Number(total?.total ?? 0) >= BOT_LIMITS.botsPerUser) {
      return NextResponse.json(
        {
          error: `Você atingiu o limite de ${BOT_LIMITS.botsPerUser} bots. Arquive bots que não usa mais para liberar espaço.`,
        },
        { status: 403 }
      );
    }

    // Endereço interno corporativo: derivado do nome e único por usuário.
    const existingHandles = await db
      .select({ handle: agents.handle })
      .from(agents)
      .where(and(eq(agents.userId, user.id), eq(agents.kind, BOT_KIND)));
    const handle = allocateBotHandle(
      parsed.value.name,
      existingHandles.map((row) => row.handle ?? "").filter(Boolean)
    );

    const now = new Date();
    const inserted = await db
      .insert(agents)
      .values({
        userId: user.id,
        kind: BOT_KIND,
        name: parsed.value.name,
        handle,
        description: parsed.value.description,
        avatar: parsed.value.avatar,
        instructions: parsed.value.instructions,
        tools: parsed.value.tools,
        knowledge: parsed.value.knowledge,
        model: parsed.value.model,
        memoryEnabled: parsed.value.memoryEnabled,
        welcomeMessage: parsed.value.welcomeMessage,
        status: parsed.value.status,
        isFavorite: false,
        isArchived: parsed.value.status === "archived",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return NextResponse.json({ bot: inserted[0] }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/bots]", err);
    return NextResponse.json({ error: "Erro ao criar bot." }, { status: 500 });
  }
}
