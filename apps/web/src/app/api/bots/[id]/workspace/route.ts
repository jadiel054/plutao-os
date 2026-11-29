import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import {
  WORKSPACE_LIMITS,
  countBotWorkspaceFiles,
  deleteBotWorkspaceFile,
  listBotWorkspaceFiles,
  readBotWorkspaceFile,
  sanitizeWorkspacePath,
  writeBotWorkspaceFile,
} from "@/lib/bots/workspaceFiles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Workspace persistente do bot (tabela bot_workspace_files).
 * Isolamento: bot precisa pertencer ao usuário da sessão (404 para terceiros).
 */

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  try {
    const { searchParams } = new URL(req.url);
    const path = searchParams.get("path");
    if (path) {
      const file = await readBotWorkspaceFile(id, user.id, path);
      if (!file) return NextResponse.json({ error: "FILE_NOT_FOUND" }, { status: 404 });
      return NextResponse.json({ file });
    }
    const files = await listBotWorkspaceFiles(id, user.id);
    return NextResponse.json({
      files: files.map(({ content, ...rest }) => ({
        ...rest,
        content: content.length > 2000 ? `${content.slice(0, 2000)}…` : content,
        truncated: content.length > 2000,
      })),
      limits: WORKSPACE_LIMITS,
    });
  } catch (err) {
    console.error("[GET /api/bots/[id]/workspace]", err);
    return NextResponse.json({ error: "Erro ao carregar workspace." }, { status: 500 });
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });
  if (bot.isArchived || bot.status === "archived") {
    return NextResponse.json({ error: "BOT_ARCHIVED", message: "Bot arquivado não recebe novos arquivos." }, { status: 409 });
  }

  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
    const total = await countBotWorkspaceFiles(id, user.id);
    if (total >= WORKSPACE_LIMITS.maxFiles && !sanitizeWorkspacePath(body.path)) {
      return NextResponse.json({ error: "INVALID_PATH" }, { status: 400 });
    }
    const result = await writeBotWorkspaceFile(id, user.id, {
      path: body.path,
      content: body.content,
      source: "user",
    });
    if (!result.ok) {
      const messages: Record<string, { message: string; status: number }> = {
        INVALID_PATH: { message: "Caminho inválido: use um caminho relativo sem '..'.", status: 400 },
        TOO_LARGE: { message: `Arquivo acima de ${Math.floor(WORKSPACE_LIMITS.maxFileBytes / 1024)} KB.`, status: 413 },
        LIMIT_REACHED: { message: `Limite de ${WORKSPACE_LIMITS.maxFiles} arquivos no workspace.`, status: 403 },
        PERSIST_FAILED: { message: "Não foi possível salvar o arquivo.", status: 500 },
      };
      const entry = messages[result.code] ?? { message: result.code, status: 400 };
      return NextResponse.json({ error: result.code, message: entry.message }, { status: entry.status });
    }
    return NextResponse.json({ file: result.file }, { status: 201 });
  } catch (err) {
    console.error("[POST /api/bots/[id]/workspace]", err);
    return NextResponse.json({ error: "Erro ao salvar arquivo." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id, { includeArchived: true });
  if (!bot) return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });

  const { searchParams } = new URL(req.url);
  const path = searchParams.get("path");
  if (!path) return NextResponse.json({ error: "Informe ?path= do arquivo." }, { status: 400 });
  const removed = await deleteBotWorkspaceFile(id, user.id, path);
  if (!removed) return NextResponse.json({ error: "FILE_NOT_FOUND" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
