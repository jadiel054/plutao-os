import { NextRequest, NextResponse } from "next/server";
import { requireUser, AuthError } from "@/lib/auth/session";
import { getUserRuntimeJobHealth } from "@/lib/runtime/runtimeJobHealth";
import { processUserRuntimeJobs } from "@/lib/runtime/processUserJobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Allow multi-job drain within Vercel Pro limits. */
export const maxDuration = 300;

/** GET /api/runtime/queue — contagens da fila do usuário autenticado. */
export async function GET() {
  try {
    const user = await requireUser();
    let queue;
    try {
      queue = await getUserRuntimeJobHealth(user.id);
    } catch (healthErr) {
      // Falha transitória (ex.: Neon HTTP) não deve virar "Falha ao ler fila
      // do worker" no painel: uma única nova tentativa antes do 503.
      console.warn("[GET /api/runtime/queue] health read failed, retrying once:", healthErr);
      queue = await getUserRuntimeJobHealth(user.id);
    }
    return NextResponse.json({
      ok: true,
      scope: "user",
      userId: user.id,
      queue,
    });
  } catch (e) {
    if (e instanceof AuthError) {
      return NextResponse.json({ ok: false, error: "UNAUTHORIZED" }, { status: 401 });
    }
    console.error("[GET /api/runtime/queue]", e);
    return NextResponse.json({ ok: false, error: "QUEUE_UNAVAILABLE" }, { status: 503 });
  }
}

/**
 * POST /api/runtime/queue — processa até N jobs PENDING do próprio usuário.
 * Body opcional: { maxJobs?: number } (1–8, default 8).
 */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser();
    const body = await req.json().catch(() => ({}));
    const raw = typeof body.maxJobs === "number" ? body.maxJobs : 8;
    const maxJobs = Math.max(1, Math.min(8, Math.floor(raw)));

    const result = await processUserRuntimeJobs(user.id, maxJobs);
    const queue = await getUserRuntimeJobHealth(user.id);

    return NextResponse.json({
      ok: true,
      scope: "user",
      processed: result.processed,
      releasedApprovals: result.releasedApprovals,
      queue,
    });
  } catch (e) {
    if (e instanceof AuthError) {
      return NextResponse.json({ ok: false, error: "UNAUTHORIZED" }, { status: 401 });
    }
    console.error("[POST /api/runtime/queue]", e);
    return NextResponse.json(
      {
        ok: false,
        error: e instanceof Error ? e.message : "PROCESS_FAILED",
      },
      { status: 500 }
    );
  }
}
