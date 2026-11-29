import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { del, put } from "@vercel/blob";
import { agents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Avatar persistente do bot (0037).
 *
 * POST: upload de imagem (multipart `file`) para o Vercel Blob — armazenamento
 * durável, NUNCA base64 no campo de perfil. Validação fail-closed de tipo
 * (png/jpeg/webp), tamanho (≤ 2 MB) e assinatura (magic bytes).
 * DELETE: remove a imagem e volta ao avatar emoji/biblioteca.
 */

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x44 && bytes[3] === 0x45 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });
  if (bot.isArchived || bot.status === "archived") {
    return NextResponse.json({ error: "BOT_ARCHIVED", message: "Bot arquivado não muda de avatar." }, { status: 409 });
  }

  try {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "Envie o campo multipart 'file'." }, { status: 400 });
    }
    if (file.size <= 0 || file.size > MAX_AVATAR_BYTES) {
      return NextResponse.json(
        { error: "AVATAR_TOO_LARGE", message: "Imagem deve ter até 2 MB." },
        { status: 413 }
      );
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sniffed = detectImageMime(bytes);
    if (!sniffed || !ALLOWED_MIME.has(sniffed)) {
      return NextResponse.json(
        { error: "AVATAR_INVALID_TYPE", message: "Use PNG, JPEG ou WebP." },
        { status: 415 }
      );
    }

    const previousUrl = bot.avatarUrl;
    const blob = await put(`bot-avatars/${user.id}/${id}-${Date.now()}`, Buffer.from(bytes), {
      contentType: sniffed,
      access: "public",
      addRandomSuffix: true,
    });

    const updated = await getDb()
      .update(agents)
      .set({ avatarUrl: blob.url, updatedAt: new Date() })
      .where(and(eq(agents.id, id), eq(agents.userId, user.id)))
      .returning({ id: agents.id, avatarUrl: agents.avatarUrl });

    if (previousUrl) {
      await del(previousUrl).catch(() => undefined);
    }

    return NextResponse.json({ avatarUrl: updated[0]?.avatarUrl ?? blob.url }, { status: 200 });
  } catch (err) {
    console.error("[POST /api/bots/[id]/avatar]", err);
    return NextResponse.json({ error: "AVATAR_UPLOAD_FAILED", message: "Não foi possível salvar a imagem." }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  try {
    if (bot.avatarUrl) {
      await del(bot.avatarUrl).catch(() => undefined);
    }
    await getDb()
      .update(agents)
      .set({ avatarUrl: null, updatedAt: new Date() })
      .where(and(eq(agents.id, id), eq(agents.userId, user.id)));
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[DELETE /api/bots/[id]/avatar]", err);
    return NextResponse.json({ error: "AVATAR_REMOVE_FAILED" }, { status: 500 });
  }
}
