/**
 * Front 2 — persistência durável do artefato gerado por uma missão.
 *
 * Problema (provado em produção, reteste pós-PR #232): o export (`files.export_*`)
 * escrevia os bytes só no storage em memória por execução (`InMemoryStorage`),
 * que não sobrevive entre invocações serverless — e nenhuma rota servia esses
 * arquivos. A missão chegava a COMPLETED com DoD PASSED, mas o artefato não
 * tinha download nem preview (`/exports/...` → 404).
 *
 * Decisão de design — reutilizar a tabela `artifacts` (Postgres/Neon, já no
 * stack, migration 0003, sem migration nova e sem variável de ambiente nova):
 *  - formatos texto (html, md): conteúdo íntegro em `artifacts.content`;
 *  - formatos binários (pdf, xlsx): conteúdo em base64 em `artifacts.content`
 *    com `metadata.encoding = "base64"` (exports têm teto de 5 MB → no máximo
 *    ~6,7 MB de texto, suportado pela coluna; evita depender de
 *    `BLOB_READ_WRITE_TOKEN`, cuja presença em produção não está verificada —
 *    sem ele, o binário via Vercel Blob seria 404, o mesmo bug de novo).
 *  - a linha carrega `user_id` + `mission_id`; todas as rotas de leitura
 *    filtram por `userId` da sessão — outro usuário recebe 404, nunca o arquivo.
 *  - idempotente: o dispatcher pode reexecutar a mesma tool call (retry do nó);
 *    um artefato com mesmo `path` + `size` na missão é reutilizado, sem duplicar.
 *
 * A falha de persistência é erro (não silenciada): sem ela o artefato some e a
 * missão "completa" sem entrega — o bug original. O executor registra
 * `ARTIFACT_PERSIST_FAILED` e pode regenerar o arquivo no retry.
 */

import { and, eq } from "drizzle-orm";
import { artifacts } from "@plutao/db";
import { getDb } from "@/lib/db";
import { detectArtifactType } from "@/lib/artifacts";
import { getOwnedMission } from "@/lib/missions/ownership";

export type MissionExportFormat = "pdf" | "xlsx" | "markdown" | "html";

/** Origem registrada em `artifacts.metadata.source` para artefatos de missão. */
export const MISSION_EXPORT_SOURCE = "mission_export";

/** Formatos texto são guardados íntegros; binários vão em base64. */
export function isTextExportFormat(format: MissionExportFormat): boolean {
  return format === "markdown" || format === "html";
}

/**
 * Tipo pré-visualizável como texto no preview (`/api/artifacts/[id]/preview`).
 * Binário em base64 nunca é texto — o preview responde 415.
 */
export function isPreviewableArtifactType(type: string, encoding?: string | null): boolean {
  if (encoding === "base64") return false;
  return type.startsWith("text/") || type === "application/json";
}

export type MissionArtifactValues = {
  userId: string;
  missionId: string;
  name: string;
  type: string;
  size: number;
  content: string;
  metadata: Record<string, unknown>;
};

/** Puro: mapeia os bytes do export para os valores da linha em `artifacts`. */
export function buildMissionArtifactValues(opts: {
  userId: string;
  missionId: string;
  name: string;
  path: string;
  format: MissionExportFormat;
  content: Buffer;
}): MissionArtifactValues {
  const { type } = detectArtifactType(opts.name);
  const text = isTextExportFormat(opts.format);
  return {
    userId: opts.userId,
    missionId: opts.missionId,
    name: opts.name,
    type,
    size: opts.content.length,
    content: text ? opts.content.toString("utf-8") : opts.content.toString("base64"),
    metadata: {
      source: MISSION_EXPORT_SOURCE,
      path: opts.path,
      format: opts.format,
      ...(text ? {} : { isBinary: true, encoding: "base64" }),
    },
  };
}

function metadataOf(row: { metadata: unknown }): Record<string, unknown> {
  return row.metadata && typeof row.metadata === "object"
    ? (row.metadata as Record<string, unknown>)
    : {};
}

/**
 * Persiste o artefato da missão e devolve o id. Devolve null quando a missão
 * não pertence ao usuário (nunca persiste artefato alheio). Lança em erro de
 * banco — o chamador converte em `ARTIFACT_PERSIST_FAILED`.
 */
export async function persistMissionExport(opts: {
  userId: string;
  missionId: string;
  name: string;
  path: string;
  format: MissionExportFormat;
  content: Buffer;
}): Promise<string | null> {
  const mission = await getOwnedMission(opts.missionId, opts.userId);
  if (!mission) return null;

  const values = buildMissionArtifactValues(opts);
  const db = getDb();

  const existing = await db
    .select({ id: artifacts.id, size: artifacts.size, metadata: artifacts.metadata })
    .from(artifacts)
    .where(and(eq(artifacts.missionId, opts.missionId), eq(artifacts.userId, opts.userId)));

  const duplicate = existing.find(
    (row) =>
      row.size === values.size &&
      metadataOf(row).source === MISSION_EXPORT_SOURCE &&
      metadataOf(row).path === opts.path
  );
  if (duplicate) return duplicate.id;

  const [inserted] = await db.insert(artifacts).values(values).returning();
  return inserted?.id ?? null;
}
