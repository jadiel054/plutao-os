/**
 * Bot Loja — feed de atividade "ao vivo" da rodada (F2 do executor, servidor).
 *
 * Cada passo visível da rodada vira um evento em `store_activity_events`
 * (migration 0049), agrupado por `run_key` (UUID gerado no início da
 * rodada em `POST /api/bots/store/run`): é o que o espaço do bot mostra
 * enquanto a rodada roda — feed + screenshots da página pública de busca
 * + replay, sem navegador interativo (custo zero).
 *
 * Decisões (mesmo padrão de `storeRunHistory.ts`):
 *  - Emitir é BEST-EFFORT: `emitStoreActivityEvent` NUNCA lança — falha
 *    ao gravar (inclusive tabela ausente, migration 0049 não aplicada)
 *    não derruba a rodada nem atrasa o resultado.
 *  - Screenshot JPEG em base64 com teto de 400 mil caracteres: acima
 *    disso a imagem é descartada (`detail.screenshotDropped = true`) e o
 *    evento continua — um PNG/JPEG gigante nunca incha o Neon.
 *  - Retenção: poda best-effort na escrita mantém só as últimas 12
 *    `run_key`s (3 rodadas/dia ≈ 4 dias de feed/replay).
 *  - Leitura degrada sem tabela: 42P01 → `{ tableExists: false,
 *    events: [] }` (estado "ainda não ativado", não erro 500). Outro
 *    erro de banco SOBE para a rota responder 500 tipado.
 *  - A imagem só volta para os 6 screenshots mais recentes do recorte
 *    (`screenshotDataUrl`); os demais eventos vêm com `null` — o payload
 *    do polling não carrega o histórico inteiro de imagens.
 */
import { asc, desc, inArray, sql } from "drizzle-orm";
import { storeActivityEvents } from "@plutao/db";
import { getDb } from "@/lib/db";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";

export type StoreActivityEventKind =
  | "round_started"
  | "niche_collected"
  | "ranking_ready"
  | "script_generated"
  | "screenshot"
  | "round_finished"
  | "round_failed"
  | "round_skipped"
  | "video_render_started"
  | "video_render_finished"
  | "video_render_failed"
  | "instagram_publish_started"
  | "instagram_publish_finished"
  | "instagram_publish_failed"
  | "youtube_publish_started"
  | "youtube_publish_finished"
  | "youtube_publish_failed";

export type StoreActivityEventRecord = {
  id: string;
  runKey: string;
  slot: string;
  kind: StoreActivityEventKind;
  title: string;
  detail: Record<string, unknown>;
  createdAt: string;
  /** `data:image/jpeg;base64,...` só nos 6 screenshots mais recentes. */
  screenshotDataUrl: string | null;
};

export type StoreActivityEventInput = {
  runKey: string;
  slot: string;
  kind: StoreActivityEventKind;
  title: string;
  detail?: Record<string, unknown>;
  /** JPEG em base64 (sem o prefixo data:). Acima do teto, é descartado. */
  screenshotBase64?: string | null;
};

/** Teto do screenshot em base64 (caracteres) — acima, descarta a imagem. */
export const MAX_STORE_SCREENSHOT_BASE64_CHARS = 400_000;
/** Retenção do feed: eventos das últimas N rodadas (`run_key`s). */
export const STORE_ACTIVITY_RETENTION_RUNS = 12;
/** Quantos screenshots recentes voltam com imagem na leitura. */
export const STORE_ACTIVITY_RECENT_SCREENSHOTS = 6;
/** Rodada sem evento terminal e com último evento há < 10 min = ativa. */
export const STORE_ACTIVITY_ACTIVE_WINDOW_MS = 10 * 60 * 1000;

const TERMINAL_KINDS: ReadonlySet<string> = new Set([
  "round_finished",
  "round_failed",
  "round_skipped",
]);

// ---------------------------------------------------------------------------
// Funções puras (testáveis sem banco)
// ---------------------------------------------------------------------------

/**
 * Aplica o teto do screenshot. Acima de 400 mil caracteres em base64, a
 * imagem é descartada e `detail.screenshotDropped` marca o descarte (o
 * evento continua sem imagem). Não muta o `detail` recebido. Pura.
 */
export function capScreenshot(
  screenshotBase64: string | null | undefined,
  detail: Record<string, unknown> = {}
): { screenshot: string | null; detail: Record<string, unknown> } {
  if (!screenshotBase64) return { screenshot: null, detail: { ...detail } };
  if (screenshotBase64.length > MAX_STORE_SCREENSHOT_BASE64_CHARS) {
    return { screenshot: null, detail: { ...detail, screenshotDropped: true } };
  }
  return { screenshot: screenshotBase64, detail: { ...detail } };
}

export type StoreActivityRunGroup = {
  runKey: string;
  slot: string;
  events: StoreActivityEventRecord[];
};

/**
 * Agrupa eventos por rodada preservando a ordem de primeira aparição de
 * cada `run_key` (e a ordem dos eventos dentro dela). Pura.
 */
export function groupEventsByRun(
  events: StoreActivityEventRecord[]
): StoreActivityRunGroup[] {
  const groups = new Map<string, StoreActivityRunGroup>();
  for (const event of events) {
    const group = groups.get(event.runKey);
    if (group) {
      group.events.push(event);
    } else {
      groups.set(event.runKey, { runKey: event.runKey, slot: event.slot, events: [event] });
    }
  }
  return [...groups.values()];
}

/**
 * `run_key` da rodada ativa mais recente, ou null. Ativa = começou
 * (`round_started`), ainda não terminou (sem evento terminal) e o último
 * evento é de menos de 10 minutos atrás — rodada que morreu no meio
 * (worker caiu) para de parecer "ao vivo" depois da janela. Aceita os
 * eventos de uma rodada só ou de várias (agrupa por `run_key`). Pura.
 */
export function activeRunKey(
  events: StoreActivityEventRecord[],
  now: Date = new Date()
): string | null {
  let active: { runKey: string; lastAt: number } | null = null;
  for (const group of groupEventsByRun(events)) {
    const started = group.events.some((event) => event.kind === "round_started");
    const finished = group.events.some((event) => TERMINAL_KINDS.has(event.kind));
    if (!started || finished) continue;
    const lastAt = Math.max(
      ...group.events.map((event) => new Date(event.createdAt).getTime())
    );
    if (!Number.isFinite(lastAt)) continue;
    if (now.getTime() - lastAt >= STORE_ACTIVITY_ACTIVE_WINDOW_MS) continue;
    if (!active || lastAt > active.lastAt) active = { runKey: group.runKey, lastAt };
  }
  return active?.runKey ?? null;
}

/** Há rodada ativa nestes eventos? Ver `activeRunKey`. Pura. */
export function isRunActive(
  events: StoreActivityEventRecord[],
  now: Date = new Date()
): boolean {
  return activeRunKey(events, now) !== null;
}

/**
 * Ids dos screenshots que voltam com imagem: os `limit` mais recentes
 * (por `createdAt`) entre os eventos que têm screenshot. Pura.
 */
export function recentScreenshotEventIds(
  events: Array<{ id: string; createdAt: string; hasScreenshot: boolean }>,
  limit: number = STORE_ACTIVITY_RECENT_SCREENSHOTS
): string[] {
  return events
    .filter((event) => event.hasScreenshot)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, Math.max(0, limit))
    .map((event) => event.id);
}

// ---------------------------------------------------------------------------
// Escrita (best-effort, nunca lança)
// ---------------------------------------------------------------------------

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?store_activity_events"? does not exist/i.test(text);
}

/**
 * Poda de retenção: apaga eventos além das últimas 12 rodadas REAIS
 * (run_keys com `round_started`). Tentativas deduplicadas
 * (`round_skipped`, até ~3/slot/dia) não consomem vaga de retenção nem
 * do feed — são ruído de auditoria, podadas após 7 dias.
 */
async function pruneStoreActivityEvents(): Promise<void> {
  const db = getDb();
  const stale = await db
    .select({ runKey: storeActivityEvents.runKey })
    .from(storeActivityEvents)
    .groupBy(storeActivityEvents.runKey)
    .having(sql`bool_or(${storeActivityEvents.kind} = 'round_started')`)
    .orderBy(desc(sql`max(${storeActivityEvents.createdAt})`))
    .offset(STORE_ACTIVITY_RETENTION_RUNS);
  const staleKeys = stale.map((row) => row.runKey).filter(Boolean);
  if (staleKeys.length > 0) {
    await db
      .delete(storeActivityEvents)
      .where(inArray(storeActivityEvents.runKey, staleKeys));
  }
  await db
    .delete(storeActivityEvents)
    .where(
      sql`${storeActivityEvents.kind} = 'round_skipped' and ${storeActivityEvents.createdAt} < now() - interval '7 days'`
    );
  // Eventos de vídeo (F3, run_key = id do vídeo) não consomem retenção
  // de rodadas; poda própria de 30 dias.
  await db
    .delete(storeActivityEvents)
    .where(
      sql`${storeActivityEvents.kind} like 'video_%' and ${storeActivityEvents.createdAt} < now() - interval '30 days'`
    );
}

/**
 * Emite um evento do feed. BEST-EFFORT: nunca lança — sem a tabela
 * (migration 0049 aguardando autorização) ou com o banco fora, a rodada
 * segue e só o feed fica sem o evento. A poda de retenção também é
 * best-effort e não invalida a emissão.
 */
export async function emitStoreActivityEvent(
  input: StoreActivityEventInput
): Promise<void> {
  try {
    const { screenshot, detail } = capScreenshot(input.screenshotBase64, input.detail ?? {});
    const db = getDb();
    await db.insert(storeActivityEvents).values({
      runKey: input.runKey,
      slot: input.slot,
      kind: input.kind,
      title: input.title,
      detail,
      screenshot,
    });
  } catch (error) {
    if (!isMissingTableError(error)) {
      console.warn(
        "[storeActivity] emitir evento falhou (rodada segue):",
        error instanceof Error ? error.message : "unknown"
      );
    }
    return;
  }
  try {
    await pruneStoreActivityEvents();
  } catch (error) {
    if (!isMissingTableError(error)) {
      console.warn(
        "[storeActivity] poda de retenção falhou (feed segue):",
        error instanceof Error ? error.message : "unknown"
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Leitura (últimas N rodadas, ordem cronológica)
// ---------------------------------------------------------------------------

export type StoreActivityListing = {
  tableExists: boolean;
  events: StoreActivityEventRecord[];
};

function asDetail(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Eventos das últimas `limitRuns` rodadas (por atividade mais recente),
 * devolvidos em ordem cronológica crescente — o feed lê de cima para
 * baixo. A imagem só acompanha os 6 screenshots mais recentes do
 * recorte. Tabela ausente degrada para `tableExists: false`; outro erro
 * de banco sobe para a rota responder 500 tipado.
 */
export async function listStoreActivityEvents(
  limitRuns = 5
): Promise<StoreActivityListing> {
  const clamped = Math.min(
    STORE_ACTIVITY_RETENTION_RUNS,
    Math.max(1, Math.floor(limitRuns) || 5)
  );
  try {
    const db = getDb();
    const recentRuns = await db
      .select({ runKey: storeActivityEvents.runKey })
      .from(storeActivityEvents)
      .groupBy(storeActivityEvents.runKey)
      // Só rodadas reais, renders de vídeo e publicações ocupam o feed;
      // skip de dedupe é ruído de auditoria.
      .having(
        sql`bool_or(${storeActivityEvents.kind} in ('round_started', 'video_render_started', 'instagram_publish_started'))`
      )
      .orderBy(desc(sql`max(${storeActivityEvents.createdAt})`))
      .limit(clamped);
    const runKeys = recentRuns.map((row) => row.runKey).filter(Boolean);
    if (runKeys.length === 0) return { tableExists: true, events: [] };

    const rows = await db
      .select({
        id: storeActivityEvents.id,
        runKey: storeActivityEvents.runKey,
        slot: storeActivityEvents.slot,
        kind: storeActivityEvents.kind,
        title: storeActivityEvents.title,
        detail: storeActivityEvents.detail,
        createdAt: storeActivityEvents.createdAt,
        hasScreenshot: sql<boolean>`${storeActivityEvents.screenshot} is not null`,
      })
      .from(storeActivityEvents)
      .where(inArray(storeActivityEvents.runKey, runKeys))
      .orderBy(asc(storeActivityEvents.createdAt), asc(storeActivityEvents.id));

    const meta = rows.map((row) => ({
      id: row.id,
      runKey: row.runKey,
      slot: row.slot,
      kind: row.kind as StoreActivityEventKind,
      title: row.title,
      detail: asDetail(row.detail),
      createdAt:
        row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      hasScreenshot: row.hasScreenshot === true,
    }));

    const screenshotIds = recentScreenshotEventIds(meta);
    const screenshotById = new Map<string, string>();
    if (screenshotIds.length > 0) {
      const shots = await db
        .select({ id: storeActivityEvents.id, screenshot: storeActivityEvents.screenshot })
        .from(storeActivityEvents)
        .where(inArray(storeActivityEvents.id, screenshotIds));
      const wanted = new Set(screenshotIds);
      for (const shot of shots) {
        if (shot.screenshot && wanted.has(shot.id)) {
          screenshotById.set(shot.id, shot.screenshot);
        }
      }
    }

    return {
      tableExists: true,
      events: meta.map(({ hasScreenshot: _hasScreenshot, ...event }) => {
        const base64 = screenshotById.get(event.id);
        return {
          ...event,
          screenshotDataUrl: base64 ? `data:image/jpeg;base64,${base64}` : null,
        };
      }),
    };
  } catch (error) {
    if (isMissingTableError(error)) return { tableExists: false, events: [] };
    throw error;
  }
}
