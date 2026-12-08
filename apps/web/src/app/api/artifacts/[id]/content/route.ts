import { get } from "@vercel/blob";
import { and, eq } from "drizzle-orm";
import { artifacts } from "@plutao/db";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Front 2 — download do artefato do PRÓPRIO usuário (owner-checked).
 *
 * Fontes, nesta ordem:
 *  1. Vercel Blob privado (`metadata.blobUrl`) — uploads do usuário;
 *  2. conteúdo durável em `artifacts.content` — exports de missão:
 *     texto íntegro (html/md) ou binário em base64 (`metadata.encoding`).
 *
 * Sempre `Content-Disposition: attachment` (nunca inline): o HTML gerado pelo
 * modelo nunca executa na origem do app. Binário sem blob nem base64 (ex.:
 * PDF de upload antigo sem blob) continua 404, como antes.
 */
export async function GET(_req: Request, ctx: Ctx) {
  const user = await getSessionUser();
  if (!user) return new Response("UNAUTHORIZED", { status: 401 });

  const { id } = await ctx.params;
  const [row] = await getDb()
    .select({
      name: artifacts.name,
      metadata: artifacts.metadata,
      type: artifacts.type,
      size: artifacts.size,
      content: artifacts.content,
    })
    .from(artifacts)
    .where(and(eq(artifacts.id, id), eq(artifacts.userId, user.id)))
    .limit(1);

  if (!row) return new Response("Artifact não encontrado", { status: 404 });
  const metadata = row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
  const blobUrl = typeof metadata.blobUrl === "string" ? metadata.blobUrl : null;

  if (blobUrl && process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const blob = await get(blobUrl, { access: "private" });
      if (blob?.statusCode === 200) {
        return new Response(blob.stream, {
          status: 200,
          headers: {
            "Content-Type": blob.headers.get("content-type") || row.type,
            "Content-Length": blob.headers.get("content-length") || String(row.size),
            "Content-Disposition": `attachment; filename="${safeFilename(row.name)}"`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
    } catch (error) {
      console.error("[artifacts/:id/content] blob read failed", error instanceof Error ? error.message : String(error));
    }
  }

  const stored = decodeStoredContent(row.content, row.type, metadata);
  if (stored) {
    return new Response(new Uint8Array(stored), {
      status: 200,
      headers: {
        "Content-Type": row.type,
        "Content-Length": String(stored.length),
        "Content-Disposition": `attachment; filename="${safeFilename(row.name)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return new Response("Conteúdo privado indisponível", { status: 404 });
}

/** Nome seguro para `Content-Disposition`: sem aspas, CR/LF ou barra. */
export function safeFilename(name: string): string {
  const clean = (name || "artifact").replace(/["\r\n\\/]/g, "_").trim();
  return clean || "artifact";
}

/**
 * Decodifica o conteúdo guardado no banco. Devolve null quando o artefato não
 * tem bytes servíveis aqui (binário sem base64 — ex.: imagem/PDF de upload
 * cuja única cópia era o blob; o `content` deles é só placeholder/extrato).
 */
export function decodeStoredContent(
  content: string | null | undefined,
  type: string,
  metadata: Record<string, unknown>
): Buffer | null {
  if (!content) return null;
  if (metadata.encoding === "base64") {
    if (!/^[A-Za-z0-9+/=\s]*$/.test(content)) return null;
    return Buffer.from(content, "base64");
  }
  // Texto íntegro no banco (html/md/json/texto).
  if (type.startsWith("text/") || type === "application/json") {
    return Buffer.from(content, "utf-8");
  }
  return null;
}
