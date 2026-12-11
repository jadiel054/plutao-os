import { AuthError, requireUser } from "@/lib/auth/session";
import {
  sanitizeItemStatusPatch,
  updateStoreRunItemStatus,
} from "@/lib/bots/storeRunHistory";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCOPE = "api/bots/store/runs/[id]/items";

const CODE_STATUS: Record<string, { status: number; message: string; retryable: boolean }> = {
  RUN_NOT_FOUND: { status: 404, message: "Rodada não encontrada.", retryable: false },
  ITEM_NOT_FOUND: {
    status: 404,
    message: "Produto não encontrado nesta rodada.",
    retryable: false,
  },
  INVALID_PATCH: {
    status: 400,
    message: "Status inválido (o link de afiliado precisa ser uma URL https).",
    retryable: false,
  },
  TABLE_MISSING: {
    status: 409,
    message: "Painel ainda não ativado: a migration 0048 precisa ser aplicada no Neon.",
    retryable: false,
  },
  UPDATE_FAILED: {
    status: 500,
    message: "Não foi possível salvar o status do produto.",
    retryable: true,
  },
};

/**
 * PATCH /api/bots/store/runs/[id]/items — ação do painel: atualiza o
 * status operável de UM produto da rodada (escolhido / link de afiliado /
 * vídeo postado / roteiro usado). Corpo: `{ key, patch }`, onde `key` é a
 * URL do produto (ou o título) e `patch` traz só os campos que mudam.
 * Só usuário autenticado; a chave precisa existir na rodada.
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const { id } = await params;
    const body = (await req.json().catch(() => null)) as {
      key?: unknown;
      patch?: unknown;
    } | null;
    const key = typeof body?.key === "string" ? body.key : "";
    const patch = sanitizeItemStatusPatch(body?.patch);
    if (!key || !patch) {
      const spec = CODE_STATUS.INVALID_PATCH;
      return safeJsonResponse(
        { ok: false, code: "INVALID_PATCH", message: spec.message, retryable: false, reference },
        spec.status
      );
    }
    const result = await updateStoreRunItemStatus(id, key, patch);
    if (!result.ok) {
      const spec = CODE_STATUS[result.code] ?? CODE_STATUS.UPDATE_FAILED;
      return safeJsonResponse(
        { ok: false, code: result.code, message: spec.message, retryable: spec.retryable, reference },
        spec.status
      );
    }
    return safeJsonResponse({ ok: true, reference, itemStatus: result.itemStatus }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        {
          ok: false,
          code: "UNAUTHORIZED",
          message: "Faça login para atualizar o status do produto.",
          retryable: false,
          reference,
        },
        401
      );
    }
    console.warn(
      `[PATCH ${SCOPE}] atualização falhou:`,
      error instanceof Error ? error.message : "unknown"
    );
    return safeJsonResponse(
      {
        ok: false,
        code: "STORE_ITEM_UPDATE_FAILED",
        message: "Não foi possível salvar o status do produto.",
        retryable: true,
        reference,
      },
      500
    );
  }
}
