/**
 * Livro de conversão do Bot Loja (F6 do executor; servidor).
 *
 * Tabela `store_conversion_entries` (migration 0052): lançamento manual
 * semanal do Jadiel com os números do painel de afiliados do ML por
 * etiqueta. Daqui saem: o histórico da aba Conversão (cruzado com
 * rodada/produtos/publicações da etiqueta), os sinais de aprendizado
 * que a rodada injeta no ranking e a evidência da revisão de mandato.
 *
 * Degradação honesta em tudo: sem a tabela, leitura devolve
 * `tableExists: false`, escrita recusa explicando e a rodada roda sem
 * aprendizado (score idêntico ao anterior à F6). Nenhuma leitura daqui
 * pode derrubar rodada nem chat — quem chama trata como best-effort.
 */
import { desc, eq } from "drizzle-orm";
import {
  storeConversionEntries,
  storePublications,
  storeVideos,
} from "@plutao/db";
import { getDb } from "@/lib/db";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import {
  buildLearningSignals,
  parseConversionChannel,
  type LearningTagProducts,
  type StoreConversionEntry,
  type StoreConversionInput,
  type StoreConversionTagContext,
  type StoreLearningSignals,
} from "./storeConversionView";
import { listStoreRuns } from "./storeRunHistory";
import {
  EMPTY_STORE_RUN_ITEM_STATUS,
  storeRunItemKey,
  storeRunTag,
} from "./storeRunHistoryView";

function isMissingTableError(error: unknown, table: string): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return new RegExp(`relation "?${table}"? does not exist`, "i").test(text);
}

type ConversionRow = typeof storeConversionEntries.$inferSelect;

export function toStoreConversionEntry(row: ConversionRow): StoreConversionEntry {
  return {
    id: row.id,
    tag: row.tag,
    channel: parseConversionChannel(row.channel),
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    clicks: row.clicks,
    orders: row.orders,
    commissionCents: row.commissionCents,
    note: row.note,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

export type StoreConversionListing = {
  tableExists: boolean;
  entries: StoreConversionEntry[];
};

/** Lançamentos do livro, período mais recente primeiro. */
export async function listStoreConversionEntries(
  limit = 200
): Promise<StoreConversionListing> {
  const clamped = Math.min(500, Math.max(1, Math.floor(limit) || 200));
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(storeConversionEntries)
      .orderBy(desc(storeConversionEntries.periodEnd), desc(storeConversionEntries.createdAt))
      .limit(clamped);
    return { tableExists: true, entries: rows.map(toStoreConversionEntry) };
  } catch (error) {
    if (isMissingTableError(error, "store_conversion_entries")) {
      return { tableExists: false, entries: [] };
    }
    throw error;
  }
}

export type UpsertStoreConversionResult =
  | { ok: true; entry: StoreConversionEntry; corrected: boolean }
  | { ok: false; code: "TABLE_MISSING"; message: string };

/**
 * Lança (ou corrige) um registro do livro: mesma etiqueta + canal +
 * período atualiza a linha existente em vez de duplicar.
 */
export async function upsertStoreConversionEntry(
  input: StoreConversionInput
): Promise<UpsertStoreConversionResult> {
  try {
    const db = getDb();
    const now = new Date();
    const inserted = await db
      .insert(storeConversionEntries)
      .values({ ...input, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [
          storeConversionEntries.tag,
          storeConversionEntries.channel,
          storeConversionEntries.periodStart,
          storeConversionEntries.periodEnd,
        ],
        set: {
          clicks: input.clicks,
          orders: input.orders,
          commissionCents: input.commissionCents,
          note: input.note,
          updatedAt: now,
        },
      })
      .returning();
    const row = inserted[0];
    if (!row) throw new Error("STORE_CONVERSION_UPSERT_EMPTY");
    return {
      ok: true,
      entry: toStoreConversionEntry(row),
      corrected: row.createdAt.getTime() !== row.updatedAt.getTime(),
    };
  } catch (error) {
    if (isMissingTableError(error, "store_conversion_entries")) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message:
          "Livro de conversão ainda não ativado (migration 0052 não aplicada). Nada foi gravado.",
      };
    }
    throw error;
  }
}

/** Apaga um lançamento (erro de digitação sem correção possível). */
export async function deleteStoreConversionEntry(id: string): Promise<boolean> {
  try {
    const db = getDb();
    const deleted = await db
      .delete(storeConversionEntries)
      .where(eq(storeConversionEntries.id, id))
      .returning({ id: storeConversionEntries.id });
    return deleted.length > 0;
  } catch (error) {
    if (isMissingTableError(error, "store_conversion_entries")) return false;
    throw error;
  }
}

/**
 * Etiquetas conhecidas com contexto: produtos aprovados com link de
 * cada rodada (item_status.tag da F1) + publicações dos vídeos da
 * etiqueta. É o cruzamento que a aba Conversão mostra e a base dos
 * sinais de aprendizado. Best-effort: tabela ausente → contexto parcial.
 */
export async function listKnownConversionTags(): Promise<{
  contexts: StoreConversionTagContext[];
  learningTagProducts: LearningTagProducts[];
}> {
  const contexts = new Map<string, StoreConversionTagContext>();
  const learning = new Map<string, LearningTagProducts>();

  const listing = await listStoreRuns(60);
  for (const run of listing.runs) {
    if (!run.ok) continue;
    for (const item of run.ranked) {
      const status = run.itemStatus[storeRunItemKey(item)] ?? EMPTY_STORE_RUN_ITEM_STATUS;
      const tag = status.tag.trim() || (status.affiliateLink.trim() ? storeRunTag(run) : "");
      if (!tag || !status.affiliateLink.trim()) continue;
      let context = contexts.get(tag);
      if (!context) {
        context = {
          tag,
          slot: run.slot,
          runCreatedAt: run.createdAt,
          products: [],
          publications: { instagram: 0, youtube: 0 },
        };
        contexts.set(tag, context);
      }
      if (!context.products.some((product) => product.title === item.title)) {
        context.products.push({ title: item.title, price: item.price });
      }
      let learningTag = learning.get(tag);
      if (!learningTag) {
        learningTag = { tag, products: [] };
        learning.set(tag, learningTag);
      }
      if (!learningTag.products.some((product) => product.title === item.title)) {
        learningTag.products.push({
          externalId: item.externalId,
          productId: item.productId,
          title: item.title,
          price: item.price,
          announcedAt: run.createdAt,
        });
      }
    }
  }

  // Publicações por etiqueta (vídeo.tag → store_publications published).
  try {
    const db = getDb();
    const rows = await db
      .select({
        tag: storeVideos.tag,
        channel: storePublications.channel,
        state: storePublications.state,
      })
      .from(storePublications)
      .innerJoin(storeVideos, eq(storePublications.videoId, storeVideos.id));
    for (const row of rows) {
      if (row.state !== "published" || !row.tag) continue;
      let context = contexts.get(row.tag);
      if (!context) {
        context = {
          tag: row.tag,
          slot: null,
          runCreatedAt: null,
          products: [],
          publications: { instagram: 0, youtube: 0 },
        };
        contexts.set(row.tag, context);
      }
      if (row.channel === "instagram") context.publications.instagram += 1;
      else if (row.channel === "youtube") context.publications.youtube += 1;
    }
  } catch (error) {
    if (
      !isMissingTableError(error, "store_publications") &&
      !isMissingTableError(error, "store_videos")
    ) {
      console.warn(
        "[storeConversion] publicações por etiqueta falharam (contexto parcial):",
        error instanceof Error ? error.message : "unknown"
      );
    }
  }

  const sortedContexts = [...contexts.values()].sort((a, b) =>
    (b.runCreatedAt ?? "").localeCompare(a.runCreatedAt ?? "")
  );
  return { contexts: sortedContexts, learningTagProducts: [...learning.values()] };
}

/**
 * Sinais de aprendizado para a rodada. Best-effort de ponta a ponta:
 * qualquer falha devolve sinais vazios e a rodada segue como antes.
 */
export async function loadStoreLearningSignals(): Promise<StoreLearningSignals> {
  const listing = await listStoreConversionEntries();
  if (!listing.tableExists || listing.entries.length === 0) {
    return buildLearningSignals([], []);
  }
  const { learningTagProducts } = await listKnownConversionTags();
  return buildLearningSignals(listing.entries, learningTagProducts);
}

/** Publicações concluídas por canal (evidência da revisão de mandato). */
export async function countPublishedByChannel(): Promise<{
  instagram: number;
  youtube: number;
}> {
  const counts = { instagram: 0, youtube: 0 };
  try {
    const db = getDb();
    const rows = await db
      .select({ channel: storePublications.channel, state: storePublications.state })
      .from(storePublications);
    for (const row of rows) {
      if (row.state !== "published") continue;
      if (row.channel === "instagram") counts.instagram += 1;
      else if (row.channel === "youtube") counts.youtube += 1;
    }
  } catch (error) {
    if (!isMissingTableError(error, "store_publications")) {
      console.warn(
        "[storeConversion] contagem de publicações falhou:",
        error instanceof Error ? error.message : "unknown"
      );
    }
  }
  return counts;
}
