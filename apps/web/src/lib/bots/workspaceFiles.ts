/**
 * Workspace persistente do bot (0037).
 *
 * Arquivos vivem na tabela `bot_workspace_files` (banco durável), NUNCA no
 * filesystem efêmero do Vercel. Ownership duplo: `user_id` (dono) e `bot_id`
 * (workspace do bot) — toda leitura/escrita filtra pelos dois.
 *
 * Conteúdo é texto (UTF-8) até 200 KB por arquivo e 200 arquivos por bot.
 * Binários grandes pertencem ao fluxo de artifacts/Blob e entram aqui só como
 * referência em `metadata` — a limitação é declarada, não escondida.
 */

import { and, asc, eq } from "drizzle-orm";
import { botWorkspaceFiles } from "@plutao/db";
import { getDb } from "@/lib/db";
import { sanitizeText } from "@/lib/security/sanitize";

export const WORKSPACE_LIMITS = {
  maxFiles: 200,
  maxFileBytes: 200 * 1024,
  maxPathLength: 200,
} as const;

export type WorkspaceFileRecord = {
  id: string;
  botId: string;
  path: string;
  content: string;
  mime: string;
  size: number;
  source: string;
  missionId: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
};

/**
 * Normaliza e valida um caminho relativo do workspace.
 * Recusa absoluto, traversal (`..`), `~`, barra invertida e caminho vazio.
 * Retorna null quando inválido (fail-closed).
 */
export function sanitizeWorkspacePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let path = raw.trim();
  if (!path || path.length > WORKSPACE_LIMITS.maxPathLength) return null;
  if (path.includes("\\") || path.includes("\0")) return null;
  if (path.startsWith("/") || path.startsWith("~")) return null;
  // Remove "./" repetidos sem permitir "..."
  path = path.replace(/\/{2,}/g, "/");
  if (path.split("/").some((segment) => segment === ".." || segment === ".")) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._\-\/@]*$/u.test(path)) return null;
  return path.replace(/\/+$/g, "") || null;
}

export async function listBotWorkspaceFiles(
  botId: string,
  userId: string
): Promise<WorkspaceFileRecord[]> {
  try {
    const rows = await getDb()
      .select({
        id: botWorkspaceFiles.id,
        botId: botWorkspaceFiles.botId,
        path: botWorkspaceFiles.path,
        content: botWorkspaceFiles.content,
        mime: botWorkspaceFiles.mime,
        size: botWorkspaceFiles.size,
        source: botWorkspaceFiles.source,
        missionId: botWorkspaceFiles.missionId,
        createdAt: botWorkspaceFiles.createdAt,
        updatedAt: botWorkspaceFiles.updatedAt,
      })
      .from(botWorkspaceFiles)
      .where(and(eq(botWorkspaceFiles.botId, botId), eq(botWorkspaceFiles.userId, userId)))
      .orderBy(asc(botWorkspaceFiles.path));
    return rows as WorkspaceFileRecord[];
  } catch (err) {
    console.error("[bots/workspace] list falhou", err);
    return [];
  }
}

export async function readBotWorkspaceFile(
  botId: string,
  userId: string,
  path: string
): Promise<WorkspaceFileRecord | null> {
  const safePath = sanitizeWorkspacePath(path);
  if (!safePath) return null;
  try {
    const rows = await getDb()
      .select()
      .from(botWorkspaceFiles)
      .where(
        and(
          eq(botWorkspaceFiles.botId, botId),
          eq(botWorkspaceFiles.userId, userId),
          eq(botWorkspaceFiles.path, safePath)
        )
      )
      .limit(1);
    return (rows[0] as WorkspaceFileRecord | undefined) ?? null;
  } catch (err) {
    console.error("[bots/workspace] read falhou", err);
    return null;
  }
}

export type WriteWorkspaceResult =
  | { ok: true; file: WorkspaceFileRecord }
  | { ok: false; code: "INVALID_PATH" | "TOO_LARGE" | "LIMIT_REACHED" | "PERSIST_FAILED" };

export async function writeBotWorkspaceFile(
  botId: string,
  userId: string,
  input: { path: unknown; content: unknown; source?: string; missionId?: string | null }
): Promise<WriteWorkspaceResult> {
  const safePath = sanitizeWorkspacePath(input.path);
  if (!safePath) return { ok: false, code: "INVALID_PATH" };
  if (typeof input.content !== "string") return { ok: false, code: "INVALID_PATH" };
  const size = Buffer.byteLength(input.content, "utf8");
  if (size > WORKSPACE_LIMITS.maxFileBytes) return { ok: false, code: "TOO_LARGE" };
  const content = sanitizeText(input.content);
  const source =
    input.source === "bot" || input.source === "mission" ? input.source : "user";

  try {
    const db = getDb();
    const now = new Date();
    const saved = await db
      .insert(botWorkspaceFiles)
      .values({
        userId,
        botId,
        path: safePath,
        content,
        mime: "text/plain",
        size,
        source,
        missionId: input.missionId ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [botWorkspaceFiles.botId, botWorkspaceFiles.path],
        set: { content, size, source, updatedAt: now },
      })
      .returning();
    return { ok: true, file: saved[0] as WorkspaceFileRecord };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/ limite|limit|too many/i.test(message)) {
      return { ok: false, code: "LIMIT_REACHED" };
    }
    console.error("[bots/workspace] write falhou", err);
    return { ok: false, code: "PERSIST_FAILED" };
  }
}

export async function deleteBotWorkspaceFile(
  botId: string,
  userId: string,
  path: string
): Promise<boolean> {
  const safePath = sanitizeWorkspacePath(path);
  if (!safePath) return false;
  try {
    const removed = await getDb()
      .delete(botWorkspaceFiles)
      .where(
        and(
          eq(botWorkspaceFiles.botId, botId),
          eq(botWorkspaceFiles.userId, userId),
          eq(botWorkspaceFiles.path, safePath)
        )
      )
      .returning({ id: botWorkspaceFiles.id });
    return removed.length > 0;
  } catch (err) {
    console.error("[bots/workspace] delete falhou", err);
    return false;
  }
}

/** Contagem de arquivos do workspace (para limites e visão geral). */
export async function countBotWorkspaceFiles(botId: string, userId: string): Promise<number> {
  try {
    const rows = await getDb()
      .select({ id: botWorkspaceFiles.id })
      .from(botWorkspaceFiles)
      .where(and(eq(botWorkspaceFiles.botId, botId), eq(botWorkspaceFiles.userId, userId)));
    return rows.length;
  } catch {
    return 0;
  }
}
