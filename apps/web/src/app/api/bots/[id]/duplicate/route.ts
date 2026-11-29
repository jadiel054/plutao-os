import { NextRequest, NextResponse } from "next/server";
import { and, count, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { BOT_KIND, BOT_LIMITS } from "@/lib/bots/constants";
import { loadOwnedBot } from "@/lib/bots/context";
import { buildBotDuplicateValues } from "@/lib/bots/duplicate";
import { allocateBotHandle } from "@/lib/bots/handle";
import { sanitizeTitle } from "@/lib/security/sanitize";

export const runtime = "nodejs";

/** POST /api/bots/[id]/duplicate — copia a configuração para um novo bot do dono. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await params;
  try {
    const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
    if (!bot) return NextResponse.json({ error: "Bot não encontrado." }, { status: 404 });

    const body = await req.json().catch(() => ({}));
    const rawName =
      body && typeof body === "object" && typeof (body as { name?: unknown }).name === "string"
        ? sanitizeTitle((body as { name: string }).name, BOT_LIMITS.name)
        : "";

    const db = getDb();
    const [total] = await db
      .select({ total: count() })
      .from(agents)
      .where(and(eq(agents.userId, user.id), eq(agents.kind, BOT_KIND)));
    if (Number(total?.total ?? 0) >= BOT_LIMITS.botsPerUser) {
      return NextResponse.json(
        { error: `Você atingiu o limite de ${BOT_LIMITS.botsPerUser} bots.` },
        { status: 403 }
      );
    }

    const values = buildBotDuplicateValues(bot, user.id, rawName ? { name: rawName } : {});
    const existingHandles = await db
      .select({ handle: agents.handle })
      .from(agents)
      .where(and(eq(agents.userId, user.id), eq(agents.kind, BOT_KIND)));
    const inserted = await db
      .insert(agents)
      .values({
        ...values,
        handle: allocateBotHandle(
          values.name,
          existingHandles.map((row) => row.handle ?? "").filter(Boolean)
        ),
      })
      .returning();
    return NextResponse.json({ bot: inserted[0] }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/bots/[id]/duplicate]", err);
    return NextResponse.json({ error: "Erro ao duplicar bot." }, { status: 500 });
  }
}
