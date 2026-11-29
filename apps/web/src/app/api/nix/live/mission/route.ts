import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { checkMcpRateLimit } from "@/lib/mcp/audit";
import { createMissionRecord } from "@/lib/missions/createMissionRecord";
import { ensureExecutionsTable } from "@/lib/runtime/ensure";
import { enqueueMissionExecutionJob } from "@/lib/runtime/durableJobs";
import { publishRuntimeWorkerWake } from "@/lib/runtime/workerQueue";
import { resolveUserCloudModelConfig } from "@/lib/runtime/model/resolveUserConfig";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const limited = await checkMcpRateLimit(`nix-live-mission:${user.id}`);
  if (!limited.ok) {
    return NextResponse.json({ error: "RATE_LIMITED", retryAfterSec: limited.retryAfterSec }, {
      status: 429,
      headers: { "Retry-After": String(limited.retryAfterSec) },
    });
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const objective = typeof body?.objective === "string" ? body.objective.trim() : "";
  const context = typeof body?.context === "string" ? body.context.trim().slice(0, 6000) : "";
  const requestKey = typeof body?.requestId === "string" ? body.requestId.slice(0, 100) : randomUUID();
  if (objective.length < 3 || objective.length > 500) {
    return NextResponse.json({ error: "O objetivo da missão deve ter de 3 a 500 caracteres." }, { status: 400 });
  }
  const model = await resolveUserCloudModelConfig(user.id);
  if (!model.ok) return NextResponse.json({ error: "MODEL_NOT_CONFIGURED", message: model.error }, { status: 503 });

  try {
    await ensureExecutionsTable();
    const created = await createMissionRecord(user.id, {
      objective,
      context: context || "Missão delegada por voz à Nix Live.",
      constraints: "Execute pelo runtime e respeite as autorizações existentes. Escritas externas continuam condicionadas ao Write Gate e a confirmações humanas quando exigidas.",
      definitionOfDone: "Concluir o objetivo com resultados e evidências verificáveis; se houver bloqueio, registrar o motivo e o próximo passo seguro.",
      creationSource: "cockpit",
      conversationId: null,
      idempotencyKey: `nix-live:${requestKey}`,
    });
    if (created.deduplicated) {
      return NextResponse.json({ ok: true, missionId: created.mission.id, status: created.mission.status }, { status: 200 });
    }
    const queued = await enqueueMissionExecutionJob({
      missionId: created.mission.id,
      userId: user.id,
      requestId: `nix-live-${requestKey}`,
      maxAttempts: 20,
    });
    if (String(queued.job.status).toUpperCase() === "PENDING") {
      await publishRuntimeWorkerWake("mission_enqueued");
    }
    return NextResponse.json({
      ok: true,
      missionId: created.mission.id,
      jobId: queued.job.id,
      status: queued.job.status,
      message: "Missão enfileirada no runtime durável. Ações sensíveis continuam protegidas por confirmação.",
    }, { status: 202 });
  } catch (error) {
    console.error("[POST /api/nix/live/mission]", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "NIX_LIVE_MISSION_ENQUEUE_FAILED" }, { status: 503 });
  }
}
