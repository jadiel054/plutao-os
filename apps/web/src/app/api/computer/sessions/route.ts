import { AuthError, requireUser } from "@/lib/auth/session";
import { getComputerSessionHealth } from "@/lib/computer/computerSessionHealth";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCOPE = "api/computer/sessions";

/**
 * GET /api/computer/sessions — metadados das sessões duráveis do computador
 * (M2, terceira fatia): navegador (`browser_session_states`, migration 0046)
 * e terminal (`terminal_sessions`, migration 0047).
 *
 * Somente leitura, só o usuário autenticado. O payload é SÓ METADADOS
 * (escopo, último save, tamanho do blob cifrado) — nenhum cookie, variável
 * de env, comando ou saída. Tabela ausente (migration não aplicada) NÃO é
 * erro 500: vem no payload como `tableExists: false` — é o estado que o
 * painel precisa mostrar para a ativação. Toda saída é JSON tipado
 * (`code`/`message`/`retryable`/`reference`), nunca HTML 500 do framework.
 */
export async function GET() {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const sessions = await getComputerSessionHealth();
    return safeJsonResponse(
      { ok: true, scope: "user", userId: user.id, reference, sessions },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        {
          ok: false,
          code: "UNAUTHORIZED",
          message: "Faça login para ver as sessões do computador.",
          retryable: false,
          reference,
        },
        401
      );
    }
    console.warn(
      `[GET ${SCOPE}] leitura das sessões falhou:`,
      error instanceof Error ? error.message : "unknown"
    );
    return safeJsonResponse(
      {
        ok: false,
        code: "COMPUTER_SESSIONS_UNAVAILABLE",
        message: "Não foi possível ler as sessões do computador.",
        retryable: true,
        reference,
      },
      500
    );
  }
}
