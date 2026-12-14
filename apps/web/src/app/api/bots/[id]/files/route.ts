import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { BOT_FILE_LIMITS } from "@/lib/bots/botFiles";
import { extractBotFile } from "@/lib/bots/botFileExtract";
import { addBotFile, deleteBotFile, listBotFiles } from "@/lib/bots/botExtrasStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Arquivos de contexto do bot (Fatia C, migration 0055).
 *
 * GET: lista metadados (nunca o texto inteiro) dos arquivos do dono.
 * POST: upload multipart `file` (PDF/Markdown/Excel/CSV/texto, até 5 MB);
 *       o texto é extraído no servidor e só ele é guardado — o binário
 *       original não persiste. Conteúdo é dado não confiável rotulado.
 * DELETE ?id=: remove (só o dono; arquivo de outro dono = 404).
 * Sem a migration, responde activated:false / NOT_ACTIVATED honesto.
 */

const NOT_ACTIVATED_MESSAGE =
  "Arquivos do bot ainda não ativados neste servidor (migration 0055 pendente). O resto do bot segue funcionando.";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const result = await listBotFiles(id, user.id);
  return NextResponse.json({
    activated: result.activated,
    files: result.files,
    limits: BOT_FILE_LIMITS,
    ...(result.activated ? {} : { message: NOT_ACTIVATED_MESSAGE }),
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });
  if (bot.isArchived || bot.status === "archived") {
    return NextResponse.json(
      { error: "BOT_ARCHIVED", message: "Bot arquivado não recebe arquivo novo. Restaure para editar." },
      { status: 409 }
    );
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: "Envie o campo multipart 'file'." }, { status: 400 });
  }
  if (file.size > BOT_FILE_LIMITS.maxFileBytes) {
    return NextResponse.json(
      {
        error: "FILE_TOO_LARGE",
        message: `Arquivo acima do limite de ${Math.round(BOT_FILE_LIMITS.maxFileBytes / (1024 * 1024))} MB.`,
      },
      { status: 413 }
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const extraction = await extractBotFile({ fileName: file.name, bytes });
  if (!extraction.ok) {
    const status = extraction.code === "TOO_LARGE" ? 413 : 422;
    return NextResponse.json({ error: extraction.code, message: extraction.message }, { status });
  }

  const saved = await addBotFile(id, user.id, {
    fileName: extraction.fileName,
    kind: extraction.kind,
    mimeType: file.type || null,
    sizeBytes: extraction.sizeBytes,
    extractedText: extraction.extractedText,
    truncated: extraction.truncated,
  });
  if (!saved.ok) {
    if (saved.code === "NOT_ACTIVATED") {
      return NextResponse.json({ error: saved.code, message: NOT_ACTIVATED_MESSAGE }, { status: 503 });
    }
    if (saved.code === "LIMIT_REACHED") {
      return NextResponse.json(
        {
          error: saved.code,
          message: `Limite de ${BOT_FILE_LIMITS.maxFilesPerBot} arquivos por bot atingido. Remova um para enviar outro.`,
        },
        { status: 403 }
      );
    }
    return NextResponse.json({ error: saved.code, message: "Não foi possível salvar o arquivo." }, { status: 500 });
  }
  return NextResponse.json({ file: saved.file }, { status: 201 });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const fileId = new URL(req.url).searchParams.get("id");
  if (!fileId) return NextResponse.json({ error: "Informe ?id= do arquivo." }, { status: 400 });
  const removed = await deleteBotFile(id, user.id, fileId);
  if (!removed.ok) {
    if (removed.code === "NOT_ACTIVATED") {
      return NextResponse.json({ error: removed.code, message: NOT_ACTIVATED_MESSAGE }, { status: 503 });
    }
    if (removed.code === "NOT_FOUND") {
      return NextResponse.json({ error: "FILE_NOT_FOUND" }, { status: 404 });
    }
    return NextResponse.json({ error: removed.code }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
