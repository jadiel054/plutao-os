import { NextRequest, NextResponse } from "next/server";
import {
  claimPendingStoreVideos,
  completeStoreVideoRender,
} from "@/lib/bots/storeVideo";
import { storeVideoNarrationLines } from "@/lib/bots/storeVideoView";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Rota do passo de render no runner (browser-worker, F3):
 *  - GET  → vídeos pendentes (claim: pending → rendering), com as linhas
 *           de narração/legenda já derivadas do roteiro.
 *  - POST → resultado de um render `{ videoId, ok, videoUrl, engine,
 *           voice, renderMs, durationSec, sizeBytes, error }`.
 * Autenticação: `Authorization: Bearer <CRON_SECRET>` (mesmo padrão do
 * cron store-round; o app roda em localhost dentro do runner).
 */
function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.get("authorization") === `Bearer ${secret}`);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const videos = await claimPendingStoreVideos();
  return NextResponse.json({
    ok: true,
    videos: videos.map((video) => ({
      ...video,
      narrationLines: storeVideoNarrationLines(video.script),
    })),
  });
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as {
    videoId?: unknown;
    ok?: unknown;
    videoUrl?: unknown;
    engine?: unknown;
    voice?: unknown;
    renderMs?: unknown;
    durationSec?: unknown;
    sizeBytes?: unknown;
    error?: unknown;
  } | null;
  if (typeof body?.videoId !== "string" || typeof body?.ok !== "boolean") {
    return NextResponse.json(
      { ok: false, code: "INVALID_BODY", message: "Informe videoId e ok." },
      { status: 400 }
    );
  }
  const asNumber = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
  const asString = (value: unknown) => (typeof value === "string" ? value : null);
  const video = await completeStoreVideoRender(body.videoId, {
    ok: body.ok,
    videoUrl: asString(body.videoUrl),
    engine: asString(body.engine),
    voice: asString(body.voice),
    renderMs: asNumber(body.renderMs),
    durationSec: asNumber(body.durationSec),
    sizeBytes: asNumber(body.sizeBytes),
    error: asString(body.error),
  });
  if (!video) {
    return NextResponse.json(
      { ok: false, code: "VIDEO_NOT_FOUND", message: "Vídeo não encontrado." },
      { status: 404 }
    );
  }
  return NextResponse.json({ ok: true, video });
}
