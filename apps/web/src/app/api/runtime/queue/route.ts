import type { NextRequest } from "next/server";
import { requireUser, AuthError } from "@/lib/auth/session";
import { getUserRuntimeJobHealth } from "@/lib/runtime/runtimeJobHealth";
import {
  newRuntimeErrorReference,
  queueErrorFromException,
  runtimeQueueErrorResponse,
  safeJsonResponse,
} from "@/lib/runtime/runtimeJobErrors";
import type { RuntimeJobRecoveryResult } from "@/lib/runtime/durableJobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Allow multi-job drain within Vercel Pro limits. */
export const maxDuration = 300;

const SCOPE = "api/runtime/queue";
const MAX_JOBS_PER_REQUEST = 8;
const DEFAULT_MAX_JOBS = 8;

/**
 * GET /api/runtime/queue — contagens da fila do usuário autenticado.
 *
 * Esta rota é somente leitura e NÃO importa o grafo do worker em tempo de
 * módulo: o executor (modelo, tools, chat build) é carregado sob demanda no
 * POST. Assim uma falha de avaliação de qualquer módulo do executor não
 * derruba a leitura da fila (que é o que o Cockpit usa para diagnóstico).
 *
 * Toda saída é JSON com `code`/`message`/`retryable`/`reference`.
 */
export async function GET() {
  const reference = newRuntimeErrorReference("q");
  try {
    const user = await requireUser();
    const queue = await readQueueWithRetry(user.id);
    return safeJsonResponse({ ok: true, scope: "user", userId: user.id, reference, queue }, 200);
  } catch (error) {
    return queueErrorFromException({
      scope: `${SCOPE} GET`,
      reference,
      error,
      isAuthError: error instanceof AuthError,
    });
  }
}

/**
 * POST /api/runtime/queue — recupera jobs presos do usuário e processa até N
 * jobs PENDING. Body opcional: { maxJobs?: number } (1–8, default 8).
 *
 * Retorna sempre o resultado real: `processed`, `failed`, `remaining` e o
 * resumo por status. Nunca declara sucesso sem evidência da execution — quem
 * decide SUCCEEDED é `resolveRuntimeJobOutcome` (execution COMPLETED).
 */
export async function POST(req: NextRequest) {
  const reference = newRuntimeErrorReference("p");
  const startedAt = Date.now();
  try {
    const user = await requireUser();
    const parsed = await readMaxJobs(req);
    if (!parsed.ok) {
      return runtimeQueueErrorResponse({ code: "INVALID_BODY", reference, scope: "user" });
    }
    const maxJobs = parsed.maxJobs;

    // Recuperação primeiro: devolve jobs com lease expirado ao estado PENDING
    // (ou FAILED quando o teto de tentativas acabou) antes de qualquer claim.
    const recovery = await runRecoverySafely(user.id);

    // Import tardio: mantém a rota viva mesmo se o executor falhar ao carregar.
    let processUserRuntimeJobs: typeof import("@/lib/runtime/processUserJobs").processUserRuntimeJobs;
    try {
      ({ processUserRuntimeJobs } = await import("@/lib/runtime/processUserJobs"));
    } catch (importError) {
      return queueErrorFromException({
        scope: `${SCOPE} POST import`,
        reference,
        error: importError,
        fallbackCode: "PROCESSING_UNAVAILABLE",
      });
    }

    const result = await processUserRuntimeJobs(user.id, maxJobs);
    const queue = await getUserRuntimeJobHealth(user.id).catch(() => null);
    const summary = summarizeProcessed(result.processed, queue);

    return safeJsonResponse(
      {
        ok: true,
        scope: "user",
        reference,
        processed: result.processed,
        releasedApprovals: result.releasedApprovals,
        recovery,
        queue,
        summary,
        processedCount: summary.processed,
        failed: summary.failed,
        remaining: summary.remaining,
        durationMs: Date.now() - startedAt,
      },
      200
    );
  } catch (error) {
    return queueErrorFromException({
      scope: `${SCOPE} POST`,
      reference,
      error,
      isAuthError: error instanceof AuthError,
      fallbackCode: "PROCESS_FAILED",
    });
  }
}

/** Uma nova tentativa imediata antes de desistir (falha transitória do Neon HTTP). */
async function readQueueWithRetry(userId: string) {
  try {
    return await getUserRuntimeJobHealth(userId);
  } catch (first) {
    console.warn("[GET /api/runtime/queue] health read failed, retrying once");
    try {
      return await getUserRuntimeJobHealth(userId);
    } catch {
      throw first;
    }
  }
}

async function readMaxJobs(req: NextRequest): Promise<{ ok: true; maxJobs: number } | { ok: false }> {
  // Corpo vazio/inválido NÃO é erro: usa o default (comportamento anterior).
  const body = await req.json().catch(() => null);
  if (body === null || body === undefined) return { ok: true, maxJobs: DEFAULT_MAX_JOBS };
  if (typeof body !== "object" || Array.isArray(body)) return { ok: false };
  const raw = (body as Record<string, unknown>).maxJobs;
  if (raw === undefined || raw === null) return { ok: true, maxJobs: DEFAULT_MAX_JOBS };
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > MAX_JOBS_PER_REQUEST) {
    return { ok: false };
  }
  return { ok: true, maxJobs: raw };
}

/** Recuperação é best-effort: se falhar, o processamento normal continua. */
async function runRecoverySafely(
  userId: string
): Promise<RuntimeJobRecoveryResult | { ok: false; code: string; message: string }> {
  try {
    const { recoverStuckRuntimeJobs } = await import("@/lib/runtime/durableJobs");
    return await recoverStuckRuntimeJobs({ userId });
  } catch (error) {
    console.warn(
      "[POST /api/runtime/queue] recovery skipped:",
      error instanceof Error ? error.message : "unknown"
    );
    return {
      ok: false,
      code: "RECOVERY_SKIPPED",
      message: "A recuperação de jobs presos não rodou nesta tentativa.",
    };
  }
}

const SUCCEEDED_STATUSES = new Set(["SUCCEEDED"]);
const FAILED_STATUSES = new Set(["FAILED", "ERROR"]);
const REQUEUED_STATUSES = new Set(["PENDING", "REQUEUED", "CONTINUED", "WAITING_APPROVAL"]);

export type QueueProcessSummary = {
  processed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  requeued: number;
  remaining: number | null;
};

/**
 * Resumo do lote a partir do que o executor realmente retornou. `remaining`
 * vem da leitura da fila após o processamento (PENDING + RUNNING + WAITING);
 * sem leitura confiável fica `null` em vez de um número inventado.
 */
export function summarizeProcessed(
  processed: Array<Record<string, unknown>>,
  queue: { counts: { pending: number; running: number; waitingApproval: number } } | null
): QueueProcessSummary {
  const entries = Array.isArray(processed) ? processed : [];
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  let requeued = 0;
  for (const entry of entries) {
    const status = String(entry?.status ?? "").toUpperCase();
    if (SUCCEEDED_STATUSES.has(status)) succeeded += 1;
    else if (FAILED_STATUSES.has(status)) failed += 1;
    else if (status === "CANCELLED") cancelled += 1;
    else if (REQUEUED_STATUSES.has(status)) requeued += 1;
  }
  return {
    processed: entries.length,
    succeeded,
    failed,
    cancelled,
    requeued,
    remaining: queue
      ? queue.counts.pending + queue.counts.running + queue.counts.waitingApproval
      : null,
  };
}
