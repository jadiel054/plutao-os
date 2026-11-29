/**
 * Entrega persistente da criação no Chat: copia os arquivos do sandbox da
 * conversa para a tabela artifacts (metadata source=chat_build), para que o
 * resultado sobreviva a reload, nova requisição e retomada do worker, e o
 * usuário possa acessar/baixar os arquivos produzidos.
 * Best-effort: falha de entrega NUNCA quebra o fluxo de criação.
 */

import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { storageList, storageRead } from "@/lib/runtime/tools/storage";
import { detectArtifactType } from "@/lib/artifacts";

const MAX_FILES = 100;
const MAX_FILE_CHARS = 400_000;

function joinPath(dir: string, name: string): string {
  if (!dir || dir === ".") return name;
  return dir + "/" + name;
}

async function collectFiles(executionId: string, dir: string, acc: string[]): Promise<void> {
  if (acc.length >= MAX_FILES) return;
  // storageList retorna um ARRAY de entradas { name, type } (não { entries }).
  const list = await storageList(executionId, { path: dir });
  for (const entry of Array.isArray(list) ? list : []) {
    if (acc.length >= MAX_FILES) return;
    const full = joinPath(dir, entry.name);
    if (entry.type === "directory") {
      await collectFiles(executionId, full, acc);
    } else {
      acc.push(full);
    }
  }
}

/**
 * Snapshot dos arquivos do sandbox da conversa como artifacts do usuário.
 * Cada persistência substitui o snapshot anterior da mesma conversa.
 */
export async function persistChatBuildArtifacts(opts: {
  userId: string;
  conversationId: string | null;
}): Promise<{ persisted: number; paths: string[] }> {
  if (!opts.conversationId) return { persisted: 0, paths: [] };
  try {
    const paths: string[] = [];
    await collectFiles(opts.conversationId, ".", paths);

    const rows: Array<{
      userId: string;
      missionId: null;
      name: string;
      type: string;
      size: number;
      content: string;
      metadata: Record<string, string>;
    }> = [];
    for (const path of paths) {
      const file = await storageRead(opts.conversationId, { path });
      if (!file || typeof file.content !== "string") continue;
      if (file.content.length > MAX_FILE_CHARS) continue;
      rows.push({
        userId: opts.userId,
        missionId: null,
        name: path,
        type: detectArtifactType(path).type,
        size: file.content.length,
        content: file.content,
        metadata: { source: "chat_build", conversationId: opts.conversationId },
      });
    }
    const db = getDb();
    // Substituição ATÔMICA do snapshot em UMA ÚNICA statement (CTE de dados):
    // o DELETE do snapshot anterior e o INSERT do novo acontecem na mesma
    // instrução SQL — atomicidade garantida pelo PostgreSQL. Qualquer falha
    // aborta a statement inteira: a entrega anterior permanece intacta e não
    // ficam duplicatas parciais. (O cliente Neon HTTP não suporta transações
    // interativas; a CTE fornece a garantia sem transação.)
    if (rows.length === 0) {
      // Sandbox sem arquivos: apenas limpa o snapshot anterior (nada antigo é
      // apresentado como entrega atual).
      await db.execute(sql`
        DELETE FROM "artifacts"
        WHERE "user_id" = ${opts.userId}::uuid
          AND "metadata"->>'source' = 'chat_build'
          AND "metadata"->>'conversationId' = ${opts.conversationId}
      `);
      return { persisted: 0, paths: [] };
    }
    const metaJson = JSON.stringify({
      source: "chat_build",
      conversationId: opts.conversationId,
    });
    const values = sql.join(
      rows.map((r) => sql`(${r.name}, ${r.type}, ${r.size}, ${r.content})`),
      sql`, `
    );
    await db.execute(sql`
      WITH chat_build_snapshot AS (
        DELETE FROM "artifacts"
        WHERE "user_id" = ${opts.userId}::uuid
          AND "metadata"->>'source' = 'chat_build'
          AND "metadata"->>'conversationId' = ${opts.conversationId}
      )
      INSERT INTO "artifacts" ("user_id", "name", "type", "size", "content", "metadata")
      SELECT ${opts.userId}::uuid, v."name", v."type", v."size", v."content", ${metaJson}::jsonb
      FROM (VALUES ${values}) AS v("name", "type", "size", "content")
    `);
    return { persisted: rows.length, paths: rows.map((r) => r.name) };
  } catch {
    return { persisted: 0, paths: [] };
  }
}
