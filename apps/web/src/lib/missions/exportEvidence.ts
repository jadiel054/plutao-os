/**
 * Front 2 — artefato de missão na evidência.
 *
 * O dispatcher grava o resultado de `files.export_*` na evidência como texto:
 *   `tool:files.export_html → {"path":"exports/x.html","sizeBytes":1859,"format":"html","artifactId":"…"}`
 *
 * Este módulo é puro e seguro para o cliente: extrai `path`/`artifactId` desse
 * texto para o painel de evidências renderizar o link de download. Não importa
 * nada de servidor (drizzle, db, auth).
 */

export type ExportEvidenceRef = {
  path: string;
  format?: string;
  sizeBytes?: number;
  artifactId?: string;
};

/**
 * Extrai a referência do export do conteúdo da evidência. Devolve null quando
 * o conteúdo não é um resultado de export (ou o JSON está malformado).
 */
export function parseExportEvidence(content: string): ExportEvidenceRef | null {
  if (typeof content !== "string" || !content.includes("files.export_")) return null;
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(content.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof parsed.path !== "string" || !parsed.path.startsWith("exports/")) return null;
    return {
      path: parsed.path,
      format: typeof parsed.format === "string" ? parsed.format : undefined,
      sizeBytes: typeof parsed.sizeBytes === "number" ? parsed.sizeBytes : undefined,
      artifactId: typeof parsed.artifactId === "string" ? parsed.artifactId : undefined,
    };
  } catch {
    return null;
  }
}
