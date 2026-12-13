import { AuthError, requireUser } from "@/lib/auth/session";
import { getActiveBotMandate } from "@/lib/bots/botMandate";
import {
  DEFAULT_INSTAGRAM_DAILY_CAP,
  MAX_INSTAGRAM_DAILY_CAP,
  YOUTUBE_PUBLISH_CAPABILITY,
} from "@/lib/bots/botMandateView";
import {
  countPublishedByChannel,
  deleteStoreConversionEntry,
  listKnownConversionTags,
  listStoreConversionEntries,
  upsertStoreConversionEntry,
} from "@/lib/bots/storeConversion";
import {
  suggestMandateCap,
  sumConversion,
  validateStoreConversionInput,
  type ConversionChannel,
} from "@/lib/bots/storeConversionView";
import { newRuntimeErrorReference, safeJsonResponse } from "@/lib/runtime/runtimeJobErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Revisão de mandato com evidência (F6): por canal, publicações feitas,
 * conversão lançada DAQUELE canal e sugestão de teto. Lançamento
 * "geral" não entra na conta de um canal específico (o ML agrupa por
 * etiqueta; sem etiqueta separada por canal, atribuir seria inventar).
 * A sugestão nunca ajusta sozinha — o botão da aba Conversão usa a
 * rota de mandato existente, decisão do Jadiel.
 */
async function mandateReview(userId: string, entries: Awaited<ReturnType<typeof listStoreConversionEntries>>["entries"]) {
  const [instagram, youtube, published] = await Promise.all([
    getActiveBotMandate(userId),
    getActiveBotMandate(userId, YOUTUBE_PUBLISH_CAPABILITY),
    countPublishedByChannel(),
  ]);
  const reviewFor = (
    channel: Exclude<ConversionChannel, "geral">,
    label: string,
    mandate: typeof instagram.mandate,
    publishedCount: number
  ) => {
    const conversion = sumConversion(entries.filter((entry) => entry.channel === channel));
    const currentCap = mandate?.constraints.maxPerDay ?? DEFAULT_INSTAGRAM_DAILY_CAP;
    return {
      channel,
      label,
      hasMandate: Boolean(mandate),
      declaredAccount: mandate?.constraints.declaredAccount ?? false,
      currentCap,
      publishedCount,
      conversion,
      suggestion: suggestMandateCap({
        channelLabel: label,
        currentCap,
        maxCap: MAX_INSTAGRAM_DAILY_CAP,
        publishedCount,
        conversion,
      }),
    };
  };
  return [
    reviewFor("instagram", "Instagram", instagram.mandate, published.instagram),
    reviewFor("youtube", "YouTube", youtube.mandate, published.youtube),
  ];
}

/**
 * GET /api/bots/store/conversion — livro de conversão (F6): lançamentos,
 * etiquetas conhecidas com contexto (rodada/produtos/publicações) e
 * revisão de mandato por canal. Sem a migration 0052:
 * `{ tableExists: false, entries: [], ... }` (aba mostra "ainda não
 * ativado", nada quebra).
 */
export async function GET() {
  const reference = newRuntimeErrorReference("r");
  try {
    const user = await requireUser();
    const [listing, known] = await Promise.all([
      listStoreConversionEntries(),
      listKnownConversionTags(),
    ]);
    const review = await mandateReview(user.id, listing.entries);
    return safeJsonResponse(
      {
        ok: true,
        reference,
        tableExists: listing.tableExists,
        entries: listing.entries,
        knownTags: known.contexts,
        mandateReview: review,
      },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para ver a conversão.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/conversion] leitura falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "READ_FAILED", message: "Não consegui ler o livro de conversão agora.", retryable: true, reference },
      500
    );
  }
}

/**
 * POST /api/bots/store/conversion — lançar (ou corrigir) os números de
 * uma etiqueta. Corpo: `{ tag, channel, periodStart, periodEnd, clicks,
 * orders, commissionReais }`. Validação em pt-BR; inválido não grava.
 */
export async function POST(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const body = await req.json().catch(() => null);
    const validated = validateStoreConversionInput(body);
    if (!validated.ok) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_ENTRY", message: validated.error, retryable: false, reference },
        400
      );
    }
    const result = await upsertStoreConversionEntry(validated.input);
    if (!result.ok) {
      return safeJsonResponse(
        { ok: false, code: result.code, message: result.message, retryable: false, reference },
        409
      );
    }
    return safeJsonResponse(
      { ok: true, reference, entry: result.entry, corrected: result.corrected },
      200
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para lançar a conversão.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/conversion] lançamento falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "SAVE_FAILED", message: "Não consegui gravar o lançamento agora.", retryable: true, reference },
      500
    );
  }
}

/** DELETE /api/bots/store/conversion?id=... — apagar um lançamento. */
export async function DELETE(req: Request) {
  const reference = newRuntimeErrorReference("r");
  try {
    await requireUser();
    const id = new URL(req.url).searchParams.get("id")?.trim();
    if (!id) {
      return safeJsonResponse(
        { ok: false, code: "INVALID_ENTRY", message: "Informe o lançamento para apagar.", retryable: false, reference },
        400
      );
    }
    const deleted = await deleteStoreConversionEntry(id);
    return safeJsonResponse({ ok: true, reference, deleted }, 200);
  } catch (error) {
    if (error instanceof AuthError) {
      return safeJsonResponse(
        { ok: false, code: "UNAUTHORIZED", message: "Faça login para apagar o lançamento.", retryable: false, reference },
        401
      );
    }
    console.warn("[store/conversion] apagar falhou:", error instanceof Error ? error.message : "unknown");
    return safeJsonResponse(
      { ok: false, code: "DELETE_FAILED", message: "Não consegui apagar agora.", retryable: true, reference },
      500
    );
  }
}
