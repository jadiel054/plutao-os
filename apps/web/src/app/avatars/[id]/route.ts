import { NextResponse } from "next/server";
import { PERSONA_AVATAR_IDS, type PersonaAvatarId } from "@/lib/preferences/personalization";

export const runtime = "nodejs";

/**
 * Imagem do avatar do catálogo: `/avatars/<id>.webp`.
 *
 * Os WebP (512px, ~25 KB) vivem em base64 em `lib/avatars/data/` porque
 * o caminho de push do repositório só aceita texto UTF-8 — binário não
 * sobe. A rota decodifica sob demanda (import dinâmico por id: o bundle
 * do chat não carrega o catálogo) e responde com cache longo; o celular
 * baixa só o avatar selecionado, uma vez.
 */
const LOADERS: Record<PersonaAvatarId, () => Promise<{ data: string }>> = {
  nix: () => import("@/lib/avatars/data/nix"),
  onix: () => import("@/lib/avatars/data/onix"),
  vega: () => import("@/lib/avatars/data/vega"),
  "orbe-ambar": () => import("@/lib/avatars/data/orbe-ambar"),
  orbito: () => import("@/lib/avatars/data/orbito"),
  eclipse: () => import("@/lib/avatars/data/eclipse"),
  cosmo: () => import("@/lib/avatars/data/cosmo"),
  orbe: () => import("@/lib/avatars/data/orbe"),
  aurora: () => import("@/lib/avatars/data/aurora"),
  bolha: () => import("@/lib/avatars/data/bolha"),
  halo: () => import("@/lib/avatars/data/halo"),
  lina: () => import("@/lib/avatars/data/lina"),
  mel: () => import("@/lib/avatars/data/mel"),
  neon: () => import("@/lib/avatars/data/neon"),
  vesper: () => import("@/lib/avatars/data/vesper"),
  iris: () => import("@/lib/avatars/data/iris"),
  zefiro: () => import("@/lib/avatars/data/zefiro"),
  raposa: () => import("@/lib/avatars/data/raposa"),
  regia: () => import("@/lib/avatars/data/regia"),
  lume: () => import("@/lib/avatars/data/lume"),
  serafim: () => import("@/lib/avatars/data/serafim"),
  violeta: () => import("@/lib/avatars/data/violeta"),
  sabio: () => import("@/lib/avatars/data/sabio"),
  plutinho: () => import("@/lib/avatars/data/plutinho"),
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: raw } = await params;
  const id = raw.replace(/\.webp$/, "") as PersonaAvatarId;
  if (!(PERSONA_AVATAR_IDS as string[]).includes(id)) {
    return NextResponse.json({ error: "Avatar não encontrado" }, { status: 404 });
  }
  const { data } = await LOADERS[id]();
  return new NextResponse(Buffer.from(data, "base64"), {
    headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
