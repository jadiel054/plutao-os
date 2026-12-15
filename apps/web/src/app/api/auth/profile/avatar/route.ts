import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { del, put } from "@vercel/blob";
import { users } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { validateAvatarBytes } from "@/lib/auth/avatarImage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Foto de perfil do usuário (0056).
 *
 * POST: upload (multipart `file`, PNG/JPEG/WebP ≤ 2 MB, magic bytes) para o
 * Vercel Blob; marca avatar_source="upload" para o login social nunca
 * sobrescrever a escolha manual.
 * DELETE: remove a foto (volta à letra inicial; o próximo login social pode
 * reconhecer a foto da conta de novo).
 * Sem a migration 0056: 503 honesto "ainda não ativado", nada quebra.
 */

function isMissingAvatarColumn(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /avatar_url|avatar_source/.test(msg) && /column|does not exist/i.test(msg);
}

const NOT_ACTIVATED = {
  error: "PROFILE_AVATAR_NOT_ACTIVATED",
  message: "Foto de perfil ainda não ativada neste servidor (migration 0056 pendente).",
};

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  try {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "Envie o campo multipart 'file'." }, { status: 400 });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const validation = validateAvatarBytes(bytes);
    if (!validation.ok) {
      return NextResponse.json(
        { error: validation.error, message: validation.message },
        { status: validation.status }
      );
    }

    const previous = await getDb()
      .select({ avatarUrl: users.avatarUrl, avatarSource: users.avatarSource })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);

    const blob = await put(`user-avatars/${user.id}-${Date.now()}`, Buffer.from(bytes), {
      contentType: validation.mime,
      access: "public",
      addRandomSuffix: true,
    });

    const updated = await getDb()
      .update(users)
      .set({ avatarUrl: blob.url, avatarSource: "upload", updatedAt: new Date() })
      .where(eq(users.id, user.id))
      .returning({ avatarUrl: users.avatarUrl });

    const previousUrl = previous[0]?.avatarUrl;
    if (previousUrl && previous[0]?.avatarSource === "upload") {
      await del(previousUrl).catch(() => undefined);
    }

    return NextResponse.json({ avatarUrl: updated[0]?.avatarUrl ?? blob.url });
  } catch (err) {
    if (isMissingAvatarColumn(err)) {
      return NextResponse.json(NOT_ACTIVATED, { status: 503 });
    }
    console.error("[POST /api/auth/profile/avatar]", err);
    return NextResponse.json(
      { error: "AVATAR_UPLOAD_FAILED", message: "Não foi possível salvar a foto." },
      { status: 500 }
    );
  }
}

export async function DELETE() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  try {
    const current = await getDb()
      .select({ avatarUrl: users.avatarUrl, avatarSource: users.avatarSource })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);

    await getDb()
      .update(users)
      .set({ avatarUrl: null, avatarSource: null, updatedAt: new Date() })
      .where(eq(users.id, user.id));

    const url = current[0]?.avatarUrl;
    if (url && current[0]?.avatarSource === "upload") {
      await del(url).catch(() => undefined);
    }
    return NextResponse.json({ ok: true, avatarUrl: null });
  } catch (err) {
    if (isMissingAvatarColumn(err)) {
      return NextResponse.json(NOT_ACTIVATED, { status: 503 });
    }
    console.error("[DELETE /api/auth/profile/avatar]", err);
    return NextResponse.json({ error: "AVATAR_REMOVE_FAILED" }, { status: 500 });
  }
}
