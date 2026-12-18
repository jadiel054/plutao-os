import { NextResponse } from "next/server";
import { BRAND_ICONS } from "@/lib/brand/iconData";

export const runtime = "nodejs";

/**
 * Ícones da identidade Órbita: `/brand/icon-512.png`, `/brand/icon-192.png`,
 * `/brand/apple-icon.png`, `/brand/favicon.ico`.
 *
 * Os binários vivem em base64 em `lib/brand/iconData.ts` porque o caminho
 * de push do repositório só aceita texto UTF-8 — mesmo padrão dos avatares.
 * Servem favicon, PWA (manifest), Apple touch icon, Open Graph e a imagem
 * do MCP/conectores (logo_uri), nas três superfícies.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> }
) {
  const { file } = await params;
  const icon = BRAND_ICONS[file];
  if (!icon) {
    return NextResponse.json({ error: "Ícone não encontrado" }, { status: 404 });
  }
  return new NextResponse(Buffer.from(icon.base64, "base64"), {
    headers: {
      "Content-Type": icon.type,
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
