import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { BOT_SKILL_CATALOG, SKILL_LIMITS } from "@/lib/bots/skills";
import { listEnabledBotSkillSlugs, setBotSkillEnabled } from "@/lib/bots/botExtrasStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Skills do bot (Fatia C, migration 0055).
 *
 * GET: catálogo completo (código, sem intermediário) + slugs ligados neste
 *      bot. Sem a migration, activated:false e nenhuma skill ligada —
 *      o catálogo continua visível para leitura.
 * PATCH { slug, enabled }: liga/desliga uma skill deste bot (só o dono).
 *      Skill ligada entra no prompt do chat e das missões; desligada sai.
 */

const NOT_ACTIVATED_MESSAGE =
  "Skills ainda não ativadas neste servidor (migration 0055 pendente). O catálogo é só leitura por enquanto e o resto do bot segue funcionando.";

function catalogPayload() {
  return BOT_SKILL_CATALOG.map((skill) => ({
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    whenToUse: skill.whenToUse,
    category: skill.category,
  }));
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const state = await listEnabledBotSkillSlugs(id, user.id);
  return NextResponse.json({
    activated: state.activated,
    catalog: catalogPayload(),
    enabledSlugs: state.enabledSlugs,
    limits: SKILL_LIMITS,
    ...(state.activated ? {} : { message: NOT_ACTIVATED_MESSAGE }),
  });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });
  if (bot.isArchived || bot.status === "archived") {
    return NextResponse.json(
      { error: "BOT_ARCHIVED", message: "Bot arquivado não muda de skill. Restaure para editar." },
      { status: 409 }
    );
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "Informe { slug, enabled }." }, { status: 400 });
  }
  const result = await setBotSkillEnabled(id, user.id, body.slug, body.enabled);
  if (!result.ok) {
    if (result.code === "NOT_ACTIVATED") {
      return NextResponse.json({ error: result.code, message: NOT_ACTIVATED_MESSAGE }, { status: 503 });
    }
    if (result.code === "UNKNOWN_SKILL") {
      return NextResponse.json({ error: result.code, message: "Skill fora do catálogo do Plutão." }, { status: 400 });
    }
    if (result.code === "LIMIT_REACHED") {
      return NextResponse.json(
        {
          error: result.code,
          message: `Limite de ${SKILL_LIMITS.maxEnabledPerBot} skills ligadas por bot (protege o contexto). Desligue uma para ligar outra.`,
        },
        { status: 403 }
      );
    }
    return NextResponse.json({ error: result.code, message: "Não foi possível salvar a skill." }, { status: 500 });
  }
  return NextResponse.json({ slug: result.slug, enabled: result.enabled });
}
