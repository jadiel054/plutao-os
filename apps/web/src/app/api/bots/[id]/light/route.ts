import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { CHAT_EXECUTABLE_TOOL_NAMES } from "@plutao/domain";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import {
  defaultLightBotProfile,
  lightBotLimitsSummary,
  lightBotToolIds,
  sanitizeLightBotProfile,
  sanitizeLightBotProfilesMap,
} from "@/lib/bots/lightBot";
import {
  mergePreferencePatch,
  normalizeStoredPreferences,
} from "@/lib/preferences/personalization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET/PUT /api/bots/[id]/light — perfil leve serverless do bot.
 *
 * Configuração em `users.preferences.botLightProfiles[botId]` (sem
 * migration, sem serviço novo, sem cobrança). Nasce desligado. Ligado,
 * o runtime de missão impõe em tempo de execução: sem
 * computador/processo/arquivos/exportações/conectores, só a
 * ferramenta interna leve já habilitada no bot e teto de passos de
 * modelo por execução. Esta rota só lê/grava a config e devolve o
 * resumo honesto dos limites — nunca dispara missão por conta própria.
 */

async function loadProfiles(userId: string) {
  const rows = await getDb()
    .select({ preferences: users.preferences })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const preferences = normalizeStoredPreferences(rows[0]?.preferences);
  return {
    preferences,
    profiles: sanitizeLightBotProfilesMap(preferences.botLightProfiles),
  };
}

function lightState(botTools: unknown, profile = defaultLightBotProfile()) {
  return {
    profile,
    limits: lightBotLimitsSummary(profile),
    // Ferramentas do bot que sobrevivem ao perfil leve (interseção,
    // nunca adição) e teto honesto do catálogo: só executor-chat.
    effectiveBotToolIds: profile.enabled ? lightBotToolIds(botTools) : null,
    catalogExecutorChatTools: [...CHAT_EXECUTABLE_TOOL_NAMES],
  };
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const { profiles } = await loadProfiles(user.id);
  return NextResponse.json({ botId: id, ...lightState(bot.tools, profiles[id]) });
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const body = await req.json().catch(() => null);
  const sanitized = sanitizeLightBotProfile(body);
  if (!sanitized.ok) {
    return NextResponse.json({ error: sanitized.error }, { status: 400 });
  }
  if (sanitized.value.enabled && (bot.isArchived || bot.status !== "active")) {
    return NextResponse.json(
      { error: "Ative o bot antes de ligar o perfil leve." },
      { status: 409 }
    );
  }

  const { preferences } = await loadProfiles(user.id);
  const merged = mergePreferencePatch(preferences, {
    botLightProfiles: { [id]: sanitized.value },
  });
  await getDb()
    .update(users)
    .set({ preferences: merged, updatedAt: new Date() })
    .where(eq(users.id, user.id));

  return NextResponse.json({ botId: id, ...lightState(bot.tools, sanitized.value) });
}
