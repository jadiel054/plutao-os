/**
 * Bot Loja — vídeos da fila de execução (F3 do executor, servidor).
 *
 * Ciclo: painel pede vídeo de item aprovado com link (F1) → registro
 * `pending` em `store_videos` (migration 0050) → o passo de render no
 * runner (browser-worker) busca pendentes na rota worker, renderiza com
 * ffmpeg + TTS offline, sobe o MP4 para URL pública (GitHub Releases) e
 * registra o resultado → painel mostra prévia e o Jadiel aprova/descarta.
 * Falha de um vídeo não derruba os outros (padrão `scriptFailures`).
 *
 * Degradação honesta: sem a tabela (migration aguardando autorização),
 * leitura devolve `tableExists: false` e escrita devolve null — nada
 * quebra, o painel mostra "ainda não ativado".
 */
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { storeRuns, storeVideos } from "@plutao/db";
import { getDb } from "@/lib/db";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import { emitStoreActivityEvent } from "./storeActivity";
import {
  parseStoreRunRecord,
  type StoreRunRecord,
} from "./storeRunHistoryView";
import {
  canTransitionStoreVideo,
  storeVideoCandidates,
  type StoreVideoRecord,
  type StoreVideoState,
} from "./storeVideoView";

export type StoreVideosListing = {
  tableExists: boolean;
  videos: StoreVideoRecord[];
};

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?store_videos"? does not exist/i.test(text);
}

type StoreVideoRow = typeof storeVideos.$inferSelect;

function toRecord(row: StoreVideoRow): StoreVideoRecord {
  const installments =
    row.installments &&
    typeof row.installments === "object" &&
    !Array.isArray(row.installments)
      ? (row.installments as StoreVideoRecord["installments"])
      : null;
  return {
    id: row.id,
    runId: row.runId,
    itemKey: row.itemKey,
    slot: row.slot,
    productTitle: row.productTitle,
    productUrl: row.productUrl,
    imageUrl: row.imageUrl,
    affiliateLink: row.affiliateLink,
    tag: row.tag,
    sellerName: row.sellerName,
    priceCents: row.priceCents,
    previousPriceCents: row.previousPriceCents,
    discountPercent: row.discountPercent,
    installments,
    script: row.script,
    caption: row.caption,
    state: row.state as StoreVideoState,
    engine: row.engine,
    voice: row.voice,
    videoUrl: row.videoUrl,
    renderMs: row.renderMs,
    durationSec: row.durationSec,
    sizeBytes: row.sizeBytes,
    error: row.error,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

export async function listStoreVideos(limit = 50): Promise<StoreVideosListing> {
  const clamped = Math.min(100, Math.max(1, Math.floor(limit) || 50));
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(storeVideos)
      .orderBy(desc(storeVideos.createdAt))
      .limit(clamped);
    return { tableExists: true, videos: rows.map(toRecord) };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, videos: [] };
    throw error;
  }
}

async function loadRun(runId: string): Promise<StoreRunRecord | null> {
  const db = getDb();
  const rows = await db.select().from(storeRuns).where(eq(storeRuns.id, runId)).limit(1);
  const row = rows[0];
  if (!row) return null;
  return parseStoreRunRecord({
    ...row,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
  });
}

export type RequestStoreVideoResult =
  | { ok: true; video: StoreVideoRecord; alreadyExisted: boolean }
  | { ok: false; code: "RUN_NOT_FOUND" | "ITEM_NOT_FOUND" | "NOT_ELIGIBLE" | "TABLE_MISSING"; message: string };

/**
 * Pede vídeo de um item da rodada. Idempotente por (run, item): se já
 * existe em estado ativo/gerado/aprovado, devolve o existente; se
 * falhou ou foi descartado, volta para `pending` com snapshot novo.
 */
export async function requestStoreVideo(
  runId: string,
  itemKey: string
): Promise<RequestStoreVideoResult> {
  const run = await loadRun(runId);
  if (!run) {
    return { ok: false, code: "RUN_NOT_FOUND", message: "Rodada não encontrada." };
  }
  const candidate = storeVideoCandidates(run).find((entry) => entry.itemKey === itemKey);
  if (!candidate) {
    return { ok: false, code: "ITEM_NOT_FOUND", message: "Produto não está nesta rodada." };
  }
  if (!candidate.eligible) {
    return {
      ok: false,
      code: "NOT_ELIGIBLE",
      message: candidate.reason ?? "Produto ainda não está pronto para vídeo.",
    };
  }
  const item = run.ranked.find(
    (entry) => (entry.url?.trim() ? entry.url.trim() : entry.title) === itemKey
  );
  if (!item) {
    return { ok: false, code: "ITEM_NOT_FOUND", message: "Produto não está nesta rodada." };
  }
  const status = run.itemStatus[itemKey];
  const scriptEntry = run.scripts.find((entry) => entry.product === item.title);
  const snapshot = {
    runId,
    itemKey,
    slot: run.slot,
    productTitle: item.title,
    productUrl: item.url ?? null,
    imageUrl: item.imageUrl ?? null,
    affiliateLink: status?.affiliateLink ?? "",
    tag: status?.tag ?? "",
    sellerName: item.sellerName ?? null,
    priceCents: Math.round(item.price * 100),
    previousPriceCents:
      item.previousPrice !== undefined ? Math.round(item.previousPrice * 100) : null,
    discountPercent: item.discountPercent ?? null,
    installments: item.installments ?? null,
    script: scriptEntry?.script ?? "",
    caption: scriptEntry?.caption ?? null,
  };
  try {
    const db = getDb();
    const existing = await db
      .select()
      .from(storeVideos)
      .where(and(eq(storeVideos.runId, runId), eq(storeVideos.itemKey, itemKey)))
      .limit(1);
    const current = existing[0];
    if (current) {
      const state = current.state as StoreVideoState;
      if (state !== "failed" && state !== "rejected") {
        return { ok: true, video: toRecord(current), alreadyExisted: true };
      }
      const updated = await db
        .update(storeVideos)
        .set({ ...snapshot, state: "pending", error: null, videoUrl: null, updatedAt: new Date() })
        .where(eq(storeVideos.id, current.id))
        .returning();
      return { ok: true, video: toRecord(updated[0]), alreadyExisted: false };
    }
    const inserted = await db.insert(storeVideos).values(snapshot).returning();
    return { ok: true, video: toRecord(inserted[0]), alreadyExisted: false };
  } catch (error) {
    if (isMissingTableError(error)) {
      return {
        ok: false,
        code: "TABLE_MISSING",
        message: "Vídeos ainda não ativados (migration 0050 aguardando aplicação).",
      };
    }
    throw error;
  }
}

/** Aprovar/descartar/pedir de novo pelo painel, com transição validada. */
export async function transitionStoreVideo(
  videoId: string,
  to: StoreVideoState
): Promise<StoreVideoRecord | null> {
  try {
    const db = getDb();
    const rows = await db.select().from(storeVideos).where(eq(storeVideos.id, videoId)).limit(1);
    const current = rows[0];
    if (!current) return null;
    if (!canTransitionStoreVideo(current.state as StoreVideoState, to)) return null;
    const updated = await db
      .update(storeVideos)
      .set({
        state: to,
        ...(to === "pending" ? { error: null, videoUrl: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(storeVideos.id, videoId))
      .returning();
    return updated[0] ? toRecord(updated[0]) : null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Worker de render (runner): buscar pendentes e registrar resultado
// ---------------------------------------------------------------------------

/** Teto de vídeos por execução do passo de render (tempo do runner). */
export const STORE_VIDEO_RENDER_BATCH = 5;

/**
 * Busca vídeos `pending` e marca `rendering` (claim simples: o passo de
 * render é único por vez — concurrency do browser-worker). Sem tabela,
 * devolve lista vazia: o passo termina sem fazer nada.
 */
export async function claimPendingStoreVideos(
  limit = STORE_VIDEO_RENDER_BATCH
): Promise<StoreVideoRecord[]> {
  try {
    const db = getDb();
    const pending = await db
      .select()
      .from(storeVideos)
      .where(eq(storeVideos.state, "pending"))
      .orderBy(asc(storeVideos.createdAt))
      .limit(Math.min(STORE_VIDEO_RENDER_BATCH, Math.max(1, limit)));
    if (pending.length === 0) return [];
    const claimed = await db
      .update(storeVideos)
      .set({ state: "rendering", updatedAt: new Date() })
      .where(
        and(
          inArray(
            storeVideos.id,
            pending.map((row) => row.id)
          ),
          eq(storeVideos.state, "pending")
        )
      )
      .returning();
    for (const row of claimed) {
      await emitStoreActivityEvent({
        runKey: row.id,
        slot: row.slot,
        kind: "video_render_started",
        title: `Gerando vídeo: ${row.productTitle}`,
        detail: { videoId: row.id, runId: row.runId },
      });
    }
    return claimed.map(toRecord);
  } catch (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }
}

export type StoreVideoRenderResult = {
  ok: boolean;
  videoUrl?: string | null;
  engine?: string | null;
  voice?: string | null;
  renderMs?: number | null;
  durationSec?: number | null;
  sizeBytes?: number | null;
  error?: string | null;
};

/** Registra o resultado do render (sucesso ou falha) e emite no feed. */
export async function completeStoreVideoRender(
  videoId: string,
  result: StoreVideoRenderResult
): Promise<StoreVideoRecord | null> {
  try {
    const db = getDb();
    const videoUrl =
      result.ok && typeof result.videoUrl === "string" && result.videoUrl.startsWith("https://")
        ? result.videoUrl
        : null;
    const succeeded = result.ok && videoUrl !== null;
    const updated = await db
      .update(storeVideos)
      .set({
        state: succeeded ? "generated" : "failed",
        videoUrl,
        engine: result.engine ?? null,
        voice: result.voice ?? null,
        renderMs: result.renderMs ?? null,
        durationSec: result.durationSec ?? null,
        sizeBytes: result.sizeBytes ?? null,
        error: succeeded
          ? null
          : (result.error?.slice(0, 500) ?? "Render falhou sem detalhe."),
        updatedAt: new Date(),
      })
      .where(eq(storeVideos.id, videoId))
      .returning();
    const row = updated[0];
    if (!row) return null;
    await emitStoreActivityEvent({
      runKey: row.id,
      slot: row.slot,
      kind: succeeded ? "video_render_finished" : "video_render_failed",
      title: succeeded
        ? `Vídeo pronto: ${row.productTitle}`
        : `Falha ao gerar vídeo: ${row.productTitle}`,
      detail: {
        videoId: row.id,
        runId: row.runId,
        videoUrl,
        renderMs: row.renderMs,
        error: row.error,
      },
    });
    return toRecord(row);
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}
