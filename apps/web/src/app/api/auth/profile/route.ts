import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Perfil do usuário: nome exibido em todas as telas.
 * A foto mora em /api/auth/profile/avatar; a leitura da identidade
 * completa (nome, email, foto) é o GET /api/auth/me.
 */
export async function PATCH(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) {
    return NextResponse.json(
      { error: "INVALID_NAME", message: "Informe um nome de até 80 caracteres." },
      { status: 400 }
    );
  }

  try {
    const updated = await getDb()
      .update(users)
      .set({ name, updatedAt: new Date() })
      .where(eq(users.id, user.id))
      .returning({ id: users.id, name: users.name, email: users.email });
    if (!updated[0]) {
      return NextResponse.json({ error: "USER_NOT_FOUND" }, { status: 404 });
    }
    return NextResponse.json({ user: updated[0] });
  } catch (err) {
    console.error("[PATCH /api/auth/profile]", err);
    return NextResponse.json(
      { error: "PROFILE_UPDATE_FAILED", message: "Não foi possível salvar o nome." },
      { status: 500 }
    );
  }
}
