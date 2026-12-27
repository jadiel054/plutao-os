import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { loadOwnedBot } from "@/lib/bots/context";
import { serializeBotMissionContext, type SerializedBotMemory } from "@/lib/bots/runtime";
import { recallBotMemories } from "@/lib/bots/memories";
import { loadBotPromptExtras } from "@/lib/bots/botExtrasStore";
import { createMissionRecord } from "@/lib/missions/createMissionRecord";
import { enqueueMissionExecutionJob } from "@/lib/runtime/durableJobs";
import { resolveUserBotCloudModelConfig } from "@/lib/runtime/model/resolveUserConfig";
import { ensureExecutionsTable } from "@/lib/runtime/ensure";
import { getPrivacyPreferences } from "@/lib/preferences/privacyServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });

  const { id } = await ctx.params;
  const bot = await loadOwnedBot(id, user.id);
  if (!bot || bot.isArchived || bot.status === "archived") {
    return NextResponse.json({ error: "BOT_NOT_FOUND" }, { status: 404 });
  }
  if (bot.status !== "active") {
    return NextResponse.json({ error: "BOT_NOT_ACTIVE", message: "Ative o bot antes de iniciar uma missão." }, { status: 409 });
  }

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const objective = typeof body?.objective === "string" ? body.objective.trim() : "";
  const context = typeof body?.context === "string" ? body.context.trim().slice(0, 6000) : "";
  const keyHeader = req.headers.get("x-idempotency-key")?.trim();
  const idempotencyKey = keyHeader || randomUUID();
  if (objective.length < 3 || objective.length > 500) {
    return NextResponse.json({ error: "O objetivo deve ter de 3 a 500 caracteres." }, { status: 400 });
  }
  if (idempotencyKey.length > 200) {
    return NextResponse.json({ error: "Chave de idempotência inválida." }, { status: 400 });
  }

  const model = await resolveUserBotCloudModelConfig(user.id, bot.model);
  if (!model.ok) {
    const status = model.code === "BOT_MODEL_NOT_ALLOWED_BY_PLAN" ? 403 : model.code === "BOT_MODEL_INVALID" ? 409 : 503;
    return NextResponse.json({ error: model.code ?? "MODEL_NOT_CONFIGURED", message: model.error }, { status });
  }

  try {
    await ensureExecutionsTable();
    // Memória durável do bot injetada no contexto (respeita memoryEnabled,
    // o toggle de privacidade do usuário — fatia 7 — e orçamento).
    const privacy = await getPrivacyPreferences(user.id);
    const memories: SerializedBotMemory[] = bot.memoryEnabled && privacy.memories
      ? (await recallBotMemories(bot.id, user.id, undefined, objective)).map((memory) => ({
          content: memory.content,
          kind: memory.kind,
        }))
      : [];
    const created = await createMissionRecord(user.id, {
      objective,
      context: serializeBotMissionContext(context || null, bot, {
        memories,
        ...(await loadBotPromptExtras(bot.id, user.id)),
      }),
      constraints: "O bot só pode usar as ferramentas habilitadas em seu perfil. Escritas externas continuam sujeitas às permissões do usuário e ao Write Gate.",
      definitionOfDone: "Concluir o objetivo com resultados e evidências verificáveis; se bloqueado, registrar exatamente o impedimento e o próximo passo seguro.",
      creationSource: "cockpit",
      conversationId: null,
      idempotencyKey: `bot:${id}:${idempotencyKey}`,
      botId: bot.id,
    });

    if (created.deduplicated) {
      return NextResponse.json({ ok: true, deduplicated: true, missionId: created.mission.id, status: created.mission.status }, { status: 200 });
    }

    const queued = await enqueueMissionExecutionJob({
      missionId: created.mission.id,
      userId: user.id,
      requestId: `bot-${id}-${idempotencyKey.slice(0, 40)}`,
      maxAttempts: 20,
    });
    // O wake mission_enqueued é publicado dentro de
    // enqueueMissionExecutionJob (wakePendingJob).
    return NextResponse.json({
      ok: true,
      botId: id,
      missionId: created.mission.id,
      executionId: queued.execution.id,
      jobId: queued.job.id,
      status: queued.job.status,
      message: "Missão enfileirada para execução pelo runtime durável.",
    }, { status: 202 });
  } catch (error) {
    console.error("[POST /api/bots/:id/run]", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "BOT_RUN_ENQUEUE_FAILED", message: "Não foi possível enfileirar a missão do bot." }, { status: 503 });
  }
}
