import type { NextRequest } from "next/server";
import { AuthError, requireUser } from "@/lib/auth/session";
import { recoverMissionRuntime } from "@/lib/runtime/missionRecovery";
import {
  newRuntimeErrorReference,
  queueErrorFromException,
  runtimeQueueErrorResponse,
  safeJsonResponse,
} from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const SCOPE = "api/missions/:id/recover";

/**
 * POST /api/missions/[id]/recover — “Retomar missão”.
 *
 * Só age quando a missão está inconsistente (em andamento sem job ativo, job
 * morto ou lease expirado). Reenfileira a execução existente ou cria uma nova
 * execution com job novo. Nunca declara a missão concluída: `COMPLETED` só vem
 * do DoD/execution, nunca desta rota.
 *
 * Respostas:
 *  - 202 REQUEUED (reenfileirado);
 *  - 409 NO_ACTION / NOT_RECOVERABLE (nada a fazer ou exige intervenção);
 *  - 503 FAILED_RETRYABLE (estado preservado, pode tentar de novo);
 *  - sempre JSON com code/message/retryable/reference.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const { id: missionId } = await ctx.params;
    const outcome = await recoverMissionRuntime(missionId, user.id, {
      requestId: req.headers.get("x-request-id"),
    });

    if (outcome.ok) {
      return safeJsonResponse(
        {
          ok: true,
          outcome: outcome.outcome,
          code: outcome.code,
          message: "Missão reenfileirada para o worker durável.",
          missionId,
          jobId: outcome.jobId,
          executionId: outcome.executionId,
          action: outcome.action,
          consistency: outcome.consistency,
          reference,
        },
        202
      );
    }

    if (outcome.outcome === "NOT_FOUND") {
      return runtimeQueueErrorResponse({
        code: "MISSION_NOT_FOUND",
        reference,
        scope: "mission",
        extra: { outcome: outcome.outcome, missionId },
      });
    }

    if (outcome.outcome === "FAILED_RETRYABLE") {
      return runtimeQueueErrorResponse({
        code: "MISSION_RECOVERY_FAILED",
        reference,
        scope: "mission",
        message: outcome.message,
        retryable: true,
        extra: {
          outcome: outcome.outcome,
          missionId,
          detail: outcome.detail ?? null,
          consistency: outcome.consistency,
        },
      });
    }

    const code =
      outcome.code === "MISSION_ALREADY_TERMINAL"
        ? "MISSION_ALREADY_TERMINAL"
        : outcome.code === "MISSION_ALREADY_ACTIVE"
          ? "MISSION_ALREADY_ACTIVE"
          : outcome.code === "MISSION_NOT_STARTED"
            ? "MISSION_NOT_STARTED"
            : "MISSION_NOT_RECOVERABLE";

    return runtimeQueueErrorResponse({
      code,
      reference,
      scope: "mission",
      message: outcome.message,
      extra: {
        outcome: outcome.outcome,
        missionId,
        consistency: outcome.consistency,
      },
    });
  } catch (error) {
    return queueErrorFromException({
      scope: `${SCOPE} POST`,
      reference,
      error,
      isAuthError: error instanceof AuthError,
      fallbackCode: "MISSION_RECOVERY_FAILED",
    });
  }
}
