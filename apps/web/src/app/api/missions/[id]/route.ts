import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { missions } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import {
  canTransition,
  isMissionStatus,
  nextStatuses,
  TERMINAL_STATUSES,
  type MissionStatus,
} from "@/lib/missions/lifecycle";
import { getOwnedMission, getOwnedProject, parseEvidence } from "@/lib/missions/ownership";
import { verifyDefinitionOfDone } from "@/lib/missions/dod";
import { getPrivacyPreferences } from "@/lib/preferences/privacyServer";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const { id } = await ctx.params;
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(missions)
      .where(and(eq(missions.id, id), eq(missions.userId, user.id)))
      .limit(1);

    const mission = rows[0];
    if (!mission) {
      return NextResponse.json({ error: "Missão não encontrada" }, { status: 404 });
    }
    const status = String(mission.status);
    return NextResponse.json({
      mission,
      allowedTransitions: nextStatuses(status),
    });
  } catch (e) {
    console.error("[missions/:id GET]", e);
    return NextResponse.json({ error: "Falha ao carregar missão" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const { id } = await ctx.params;
  try {
    const body = await req.json();
    const action = String(body.action ?? "");
    // H2 — `body.force` era aceito aqui e liberava COMPLETED sem evidência.
    // O campo é ignorado de propósito: não existe mais caminho para COMPLETED sem DoD.

    const db = getDb();
    const existing = await db
      .select({ id: missions.id, status: missions.status, shareToken: missions.shareToken })
      .from(missions)
      .where(and(eq(missions.id, id), eq(missions.userId, user.id)))
      .limit(1);

    if (!existing[0]) {
      return NextResponse.json({ error: "Missão não encontrada" }, { status: 404 });
    }

    if (action === "rename") {
      const newTitle = String(body.title ?? body.objective ?? "").trim();
      if (!newTitle) {
        return NextResponse.json({ error: "Título não pode ser vazio" }, { status: 400 });
      }
      const [updated] = await db
        .update(missions)
        .set({ objective: newTitle, updatedAt: new Date() })
        .where(and(eq(missions.id, id), eq(missions.userId, user.id)))
        .returning();
      return NextResponse.json({ mission: updated });
    }

    if (action === "pin") {
      const isPinned = Boolean(body.isPinned);
      const [updated] = await db
        .update(missions)
        .set({ isPinned, updatedAt: new Date() })
        .where(and(eq(missions.id, id), eq(missions.userId, user.id)))
        .returning();
      return NextResponse.json({ mission: updated });
    }

    if (action === "move_project") {
      const projectId = body.projectId ? String(body.projectId) : null;
      if (projectId && !(await getOwnedProject(projectId, user.id))) {
        return NextResponse.json({ error: "Projeto não encontrado" }, { status: 404 });
      }
      const [updated] = await db
        .update(missions)
        .set({ projectId, updatedAt: new Date() })
        .where(and(eq(missions.id, id), eq(missions.userId, user.id)))
        .returning();
      return NextResponse.json({ mission: updated });
    }

    if (action === "share") {
      const enable = body.enable !== false;
      if (enable) {
        const privacy = await getPrivacyPreferences(user.id);
        if (!privacy.shareLinks) {
          return NextResponse.json(
            { error: "Compartilhamento por link está desligado em Configurações → Privacidade." },
            { status: 403 }
          );
        }
      }
      let shareToken: string | null = null;
      if (enable) {
        shareToken = existing[0].shareToken || crypto.randomUUID();
      }
      const [updated] = await db
        .update(missions)
        .set({ shareToken, updatedAt: new Date() })
        .where(and(eq(missions.id, id), eq(missions.userId, user.id)))
        .returning();
      return NextResponse.json({ mission: updated, shareToken });
    }

    const from = String(existing[0].status);

    let to: MissionStatus;

    if (action === "cancel") {
      if (TERMINAL_STATUSES.has(from as MissionStatus)) {
        return NextResponse.json({ error: "Missão já finalizada" }, { status: 409 });
      }
      to = "CANCELLED";
    } else if (action === "transition") {
      const target = String(body.toStatus ?? "");
      if (!isMissionStatus(target)) {
        return NextResponse.json({ error: "Status inválido" }, { status: 400 });
      }
      if (!canTransition(from, target)) {
        return NextResponse.json(
          {
            error: "Transição não permitida",
            from,
            to: target,
            allowed: nextStatuses(from),
          },
          { status: 409 }
        );
      }
      to = target;

      // H2 — DoD: COMPLETED exige evidência. Sem evidência o teto é INCONCLUSIVE.
      if (to === "COMPLETED") {
        const full = await getOwnedMission(id, user.id);
        if (!full) {
          return NextResponse.json({ error: "Missão não encontrada" }, { status: 404 });
        }
        const evidence = parseEvidence(full.evidence);
        const dod = verifyDefinitionOfDone({
          objective: String(full.objective ?? ""),
          definitionOfDone: full.definitionOfDone,
          evidence,
        });
        if (!dod.passed) {
          to = "INCONCLUSIVE";
        }
      }
    } else {
      return NextResponse.json({ error: "Ação não suportada" }, { status: 400 });
    }

    const updated = await db
      .update(missions)
      .set({
        status: to,
        currentState: to,
        updatedAt: new Date(),
      })
      .where(and(eq(missions.id, id), eq(missions.userId, user.id)))
      .returning({
        id: missions.id,
        objective: missions.objective,
        status: missions.status,
        currentState: missions.currentState,
        updatedAt: missions.updatedAt,
      });

    return NextResponse.json({
      mission: updated[0],
      allowedTransitions: nextStatuses(to),
    });
  } catch (e) {
    console.error("[missions/:id PATCH]", e);
    return NextResponse.json({ error: "Falha ao atualizar missão" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }

  const { id } = await ctx.params;
  try {
    const db = getDb();
    const existing = await db
      .select({ id: missions.id })
      .from(missions)
      .where(and(eq(missions.id, id), eq(missions.userId, user.id)))
      .limit(1);

    if (!existing[0]) {
      return NextResponse.json({ error: "Missão não encontrada" }, { status: 404 });
    }

    await db
      .delete(missions)
      .where(and(eq(missions.id, id), eq(missions.userId, user.id)));

    return NextResponse.json({ success: true, id });
  } catch (e) {
    console.error("[missions/:id DELETE]", e);
    return NextResponse.json({ error: "Falha ao excluir missão" }, { status: 500 });
  }
}
