import { AuthError, requireUser } from "@/lib/auth/session";
import { activeRunKey, listStoreActivityEvents } from "@/lib/bots/storeActivity";
import { nextStoreSlot } from "@/lib/bots/storeRunHistoryView";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SCOPE = "api/bots/store/activity";

/**
 * GET /api/bots/store/activity — feed de atividade do Bot Loja (F2,
 * migration 0049): eventos das últimas rodadas em ordem cronológica
 * (início, coleta por nicho, ranking, roteiros, screenshots da página
 * pública, fim/falha/skip), a rodada ativa agora (se houver) e o
 * próximo horário agendado (9h/14h/19h America/Sao_Paulo).
 *
 * Somente leitura, só o usuário autenticado — é o polling do espaço do
 * bot enquanto a rodada roda. `?limitRuns=N` recorta quantas rodadas
 * recentes voltam (padrão 5, teto na retenção). Tabela ausente
 * (migration ainda não aplicada) NÃO é erro 500: vem no payload como
 * `tableExists: false` — o feed mostra "ainda não ativado" e o
 * `nextSlot` continua válido. Toda saída é JSON tipado
 * (`code`/`message`/`retryable`/`reference`), padrão de `runs/route.ts`.
 */
export async function GET(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const limitParam = Number(new URL(req.url).searchParams.get("limitRuns"));
    const limitRuns = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 5;
    const listing = await listStoreActivityEvents(limitRuns);
    return safeJsonResponse(
      {
        ok: true,
        tableExists: listing.tableExists,
        activeRunKey: activeRunKey(listing.events, new Date()),
        events: listing.events,
        nextSlot: nextStoreSlot(new Date()),
        reference,
      },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        {
          ok: false,
          code: "UNAUTHORIZED",
          message: "Faça login para ver a atividade do Bot Loja.",
          retryable: false,
          reference,
        },
        401
      );
    }
    console.warn(
      `[GET ${SCOPE}] leitura da atividade falhou:`,
      error instanceof Error ? error.message : "unknown"
    );
    return safeJsonResponse(
      {
        ok: false,
        code: "STORE_ACTIVITY_UNAVAILABLE",
        message: "Não foi possível ler a atividade do Bot Loja.",
        retryable: true,
        reference,
      },
      500
    );
  }
}
