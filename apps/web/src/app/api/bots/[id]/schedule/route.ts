import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import {
  defaultBotSchedule,
  nextBotScheduleSlot,
  sanitizeBotSchedule,
  sanitizeBotSchedulesMap,
} from "@/lib/bots/botSchedule";
import {
  mergePreferencePatch,
  normalizeStoredPreferences,
} from "@/lib/preferences/personalization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET/PUT /api/bots/[id]/schedule — agenda individual do bot (Frente B).
 *
 * Configuração em `users.preferences.botSchedules[botId]` (sem migration).
 * Nasce desligada, padrão 07:00/13:00/19:00 America/Sao_Paulo, teto de
 * 3 rodadas/dia (cadência reduzida / cota gratuita). O materializador
 * roda no runtime-worker existente; esta rota só lê/grava a config e
 * informa o próximo slot — nunca dispara missão por conta própria.
 */

async function loadSchedules(userId: string) {
  const rows = await getDb()
    .select({ preferences: users.preferences })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const preferences = normalizeStoredPreferences(rows[0]?.preferences);
  return {
    preferences,
    schedules: sanitizeBotSchedulesMap(preferences.botSchedules),
  };
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const { schedules } = await loadSchedules(user.id);
  const schedule = schedules[id] ?? defaultBotSchedule();
  return NextResponse.json({
    botId: id,
    schedule,
    nextSlot: nextBotScheduleSlot(schedule, new Date()),
  });
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const body = await req.json().catch(() => null);
  const sanitized = sanitizeBotSchedule(body);
  if (!sanitized.ok) {
    return NextResponse.json({ error: sanitized.error }, { status: 400 });
  }
  if (sanitized.value.enabled && (bot.isArchived || bot.status !== "active")) {
    return NextResponse.json(
      { error: "Ative o bot antes de ligar a agenda." },
      { status: 409 }
    );
  }

  const { preferences } = await loadSchedules(user.id);
  const merged = mergePreferencePatch(preferences, {
    botSchedules: { [id]: sanitized.value },
  });
  await getDb()
    .update(users)
    .set({ preferences: merged, updatedAt: new Date() })
    .where(eq(users.id, user.id));

  return NextResponse.json({
    botId: id,
    schedule: sanitized.value,
    nextSlot: nextBotScheduleSlot(sanitized.value, new Date()),
  });
}
