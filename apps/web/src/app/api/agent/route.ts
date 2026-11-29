import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { PRIMARY_AGENT_KIND } from "@/lib/bots/constants";
import { loadEffectiveAgentIdentity } from "@/lib/agente/identity";
import { PERSONALIZATION_LIMITS, cleanText } from "@/lib/preferences/personalization";

export const runtime = "nodejs";

/** Get or create the user's primary agent profile (kind="primary", nunca um bot). */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  try {
    const db = getDb();
    const rows = await db
      .select({
        id: agents.id,
        name: agents.name,
        identity: agents.identity,
        personality: agents.personality,
        updatedAt: agents.updatedAt,
      })
      .from(agents)
      .where(and(eq(agents.userId, user.id), eq(agents.kind, PRIMARY_AGENT_KIND)))
      .limit(1);

    let agent = rows[0];
    let status = 200;
    if (!agent) {
      const now = new Date();
      const inserted = await db
        .insert(agents)
        .values({
          userId: user.id,
          kind: PRIMARY_AGENT_KIND,
          name: "Nix",
          identity: "o operador do Plutão OS, assistente pessoal do usuário",
          personality: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning({
          id: agents.id,
          name: agents.name,
          identity: agents.identity,
          personality: agents.personality,
          updatedAt: agents.updatedAt,
        });
      agent = inserted[0];
      status = 201;
    }

    // `agent` continua sendo o perfil BASE (fonte do formulário de Identidade);
    // `effective` aplica a persona ativa e é o que a UI deve exibir como o
    // agente em ação (mesma resolução usada pelo contexto do Chat).
    const effective = await loadEffectiveAgentIdentity(user.id);
    return NextResponse.json(
      {
        agent,
        effective: {
          name: effective.name,
          identity: effective.identity,
          personality: effective.personality,
          personaId: effective.personaId,
          avatar: effective.avatar,
          isDefault: effective.isDefault,
        },
      },
      { status }
    );
  } catch (e) {
    console.error("[agent GET]", e);
    return NextResponse.json({ error: "Falha ao carregar agente" }, { status: 500 });
  }
}

/** Update primary agent profile (name / identity / personality). */
export async function PUT(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  try {
    const body = await req.json().catch(() => ({}));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Payload inválido" }, { status: 400 });
    }
    const payload = body as Record<string, unknown>;
    const limits = PERSONALIZATION_LIMITS;

    // Sanitização no servidor: controle/zero-width removidos, tamanho limitado.
    let name: string | null = null;
    if (payload.name !== undefined && payload.name !== null) {
      name = cleanText(payload.name, limits.agentName);
      if (!name) return NextResponse.json({ error: "Nome inválido" }, { status: 400 });
    }
    // `undefined`/`null` = não enviado (não mexe); string vazia/espaços = limpar.
    const identityProvided = payload.identity !== undefined && payload.identity !== null;
    const identity = identityProvided ? cleanText(payload.identity, limits.agentIdentity) : null;
    const personalityProvided = payload.personality !== undefined && payload.personality !== null;
    const personality = personalityProvided
      ? cleanText(payload.personality, limits.agentPersonality, { multiline: true, maxLines: 12 })
      : null;

    const db = getDb();
    const existing = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.userId, user.id), eq(agents.kind, PRIMARY_AGENT_KIND)))
      .limit(1);
    const now = new Date();
    if (!existing[0]) {
      const inserted = await db
        .insert(agents)
        .values({
          userId: user.id,
          kind: PRIMARY_AGENT_KIND,
          name: name || "Nix",
          identity: identity,
          personality: personality,
          createdAt: now,
          updatedAt: now,
        })
        .returning({
          id: agents.id,
          name: agents.name,
          identity: agents.identity,
          personality: agents.personality,
          updatedAt: agents.updatedAt,
        });
      return NextResponse.json({ agent: inserted[0] }, { status: 201 });
    }
    const patch: {
      name?: string;
      identity?: string | null;
      personality?: string | null;
      updatedAt: Date;
    } = { updatedAt: now };
    if (name !== null) patch.name = name;
    if (identityProvided) patch.identity = identity;
    if (personalityProvided) patch.personality = personality;
    const updated = await db
      .update(agents)
      .set(patch)
      .where(eq(agents.id, existing[0].id))
      .returning({
        id: agents.id,
        name: agents.name,
        identity: agents.identity,
        personality: agents.personality,
        updatedAt: agents.updatedAt,
      });
    return NextResponse.json({ agent: updated[0] });
  } catch (e) {
    console.error("[agent PUT]", e);
    return NextResponse.json({ error: "Falha ao atualizar agente" }, { status: 500 });
  }
}
