/**
 * Entrega persistente da criação no Chat: copia os arquivos do sandbox da
 * conversa para a tabela artifacts (metadata source=chat_build), para que o
 * resultado sobreviva a reload, nova requisição e retomada do worker, e o
 * usuário possa acessar/baixar os arquivos produzidos.
 * Best-effort: falha de entrega NUNCA quebra o fluxo de criação.
 */

import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { storageList, storageRead, storageWrite } from "@/lib/runtime/tools/storage";
import { sandboxNamespace } from "@/lib/runtime/tools/namespace";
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
    // F2: o sandbox de escrita vive no namespace userId__conversa
    // (sandboxNamespace, H8). Ler só conversationId listava um namespace
    // vazio e a entrega nunca persistia arquivo nenhum.
    const namespace = sandboxNamespace(opts.userId, opts.conversationId);
    const paths: string[] = [];
    await collectFiles(namespace, ".", paths);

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
      const file = await storageRead(namespace, { path });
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
      // Sandbox vazio NÃO apaga a entrega anterior: em serverless o storage
      // em memória morre com a instância, e vazio aqui pode ser perda de
      // instância, não o usuário apagando o sistema. O snapshot anterior é
      // a fonte de restauração da próxima fatia.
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

/**
 * F7: lê os arquivos atuais do sandbox da conversa (conteúdo) para a
 * verificação do código gerado. Best-effort: falha devolve lista vazia.
 */
export async function readChatBuildSandboxFiles(opts: {
  userId: string;
  conversationId: string | null;
}): Promise<Array<{ path: string; content: string }>> {
  if (!opts.conversationId) return [];
  try {
    const namespace = sandboxNamespace(opts.userId, opts.conversationId);
    const paths: string[] = [];
    await collectFiles(namespace, ".", paths);
    const files: Array<{ path: string; content: string }> = [];
    for (const path of paths) {
      const file = await storageRead(namespace, { path });
      if (file && typeof file.content === "string" && file.content.length <= MAX_FILE_CHARS) {
        files.push({ path, content: file.content });
      }
    }
    return files;
  } catch {
    return [];
  }
}

/**
 * F2 — persistência do sandbox entre fatias/instâncias: o storage em memória
 * da função serverless não sobrevive à troca de instância, então cada fatia
 * de criação restaura no sandbox os arquivos do snapshot entregue
 * (artifacts source=chat_build) que ainda não existam nele. Arquivo já
 * presente nunca é sobrescrito (pode ser edição mais nova ainda não
 * entregue). Best-effort: falha nunca quebra a criação.
 */
export async function restoreChatBuildArtifacts(opts: {
  userId: string;
  conversationId: string | null;
}): Promise<{ restored: number; paths: string[] }> {
  if (!opts.conversationId) return { restored: 0, paths: [] };
  try {
    const namespace = sandboxNamespace(opts.userId, opts.conversationId);
    const db = getDb();
    const result = await db.execute(sql`
      SELECT "name", "content" FROM "artifacts"
      WHERE "user_id" = ${opts.userId}::uuid
        AND "metadata"->>'source' = 'chat_build'
        AND "metadata"->>'conversationId' = ${opts.conversationId}
      ORDER BY "name"
      LIMIT ${MAX_FILES}
    `);
    const rows = (Array.isArray(result) ? result : result.rows ?? []) as Array<{
      name?: unknown;
      content?: unknown;
    }>;
    const restored: string[] = [];
    for (const row of rows) {
      const name = typeof row.name === "string" ? row.name : "";
      const content = typeof row.content === "string" ? row.content : null;
      if (!name || content === null || content.length > MAX_FILE_CHARS) continue;
      // Caminho do snapshot é dado gravado: nunca deixar escapar do sandbox.
      if (name.startsWith("/") || name.split("/").includes("..")) continue;
      const existing = await storageRead(namespace, { path: name }).catch(() => null);
      if (existing && typeof existing.content === "string") continue;
      await storageWrite(namespace, { path: name, content });
      restored.push(name);
    }
    return { restored: restored.length, paths: restored };
  } catch {
    return { restored: 0, paths: [] };
  }
}
