/**
 * Bot Loja — histórico persistido das rodadas + ações do painel (servidor).
 *
 * Problema: o resultado de cada rodada voltava só como JSON para o GitHub
 * Actions (`store-run.json` no artefato) — nada salvo no Neon, nenhuma
 * página no sistema. O painel `/bots/loja` lê daqui; a rota da rodada
 * grava aqui ao fim de cada rodada (agendada ou manual).
 *
 * Decisões:
 *  - Rodadas que FALHAM também são registradas (`ok: false` + `error`):
 *    412 de pré-condições e 500 de modelo são o que o painel precisa
 *    mostrar para acompanhar tudo.
 *  - Persistir é BEST-EFFORT: falha ao gravar (inclusive tabela ausente,
 *    migration 0048 não aplicada) NÃO derruba a rodada — loga e segue,
 *    mesmo padrão das sessões de terminal (0047). A resposta da rodada
 *    carrega `persisted: boolean` para a verificação ao vivo enxergar.
 *  - Status por produto mora em `item_status` (jsonb na rodada, chaveado
 *    por URL/título): o `ranked` já é snapshot jsonb imutável e há um
 *    único operador; tabela própria com FK só pagaria com consulta entre
 *    rodadas em escala. O status pertence ao item daquela rodada.
 *  - Disparo manual: com token configurado, o pedido vira
 *    workflow_dispatch imediato no browser-worker; sem token, fica
 *    `pending` em `store_run_requests` e o worker consome na próxima
 *    execução. O painel mostra o modo real — nunca finge que disparou.
 *    Token (nesta ordem): `PLUTAO_STORE_DISPATCH_TOKEN` (dedicado),
 *    `ARTEMIS_GH_PAT` (já usado pelo cliente Artemis para dispatch neste
 *    repo), `GITHUB_TOKEN`. Precisa de permissão Actions: write no repo
 *    `jadiel054/plutao-os` (fine-grained PAT) e vive no ambiente do app
 *    (Vercel) — nunca no cliente.
 */
import { desc, eq, inArray } from "drizzle-orm";
import { storeRunRequests, storeRuns } from "@plutao/db";
import { getDb } from "@/lib/db";
import { extractSqlState } from "@/lib/runtime/runtimeJobErrors";
import type { StoreCollectDiagnostic } from "./storeCollectDiagnostics";
import type { StoreRoundReport } from "./storeRun";
import {
  EMPTY_STORE_RUN_ITEM_STATUS,
  parseStoreRunItemStatus,
  parseStoreRunRecord,
  storeRunItemKey,
  type StoreRunItemStatus,
  type StoreRunRecord,
  type StoreRunRequestRecord,
  type StoreRunSlotId,
} from "./storeRunHistoryView";

export type StoreRunBrowserSession = {
  restored: boolean;
  persisted: boolean;
  loadError?: string;
  persistError?: string;
};

export type StoreRunRow = {
  slot: string;
  ok: boolean;
  error: string | null;
  collected: number;
  ranked: unknown;
  scripts: unknown;
  scriptFailures: unknown;
  dropped: unknown;
  tokensUsed: unknown;
  callsMade: number;
  fellBack: boolean;
  budgetExhausted: boolean;
  note: string | null;
  diagnostics: unknown;
  browserSession: unknown;
};

/** Diagnóstico resumido para o painel: sem textSample/finalUrl longos. */
function summarizeDiagnostic(diagnostic: StoreCollectDiagnostic) {
  return {
    niche: diagnostic.niche,
    source: diagnostic.source,
    priceMatches: diagnostic.priceMatches,
    ...(diagnostic.scraperTotalCount !== undefined
      ? { scraperTotalCount: diagnostic.scraperTotalCount }
      : {}),
    ...(diagnostic.blockedByWall ? { blockedByWall: true } : {}),
    ...(diagnostic.looksLikeVerification ? { looksLikeVerification: true } : {}),
    ...(diagnostic.error ? { error: diagnostic.error } : {}),
  };
}

/** Mapeamento relatório → linha (puro, testável sem banco). */
export function buildStoreRunRow(
  report: StoreRoundReport,
  diagnostics: StoreCollectDiagnostic[] = [],
  browserSession?: StoreRunBrowserSession
): StoreRunRow {
  return {
    slot: report.slot,
    ok: true,
    error: null,
    collected: report.collected,
    ranked: report.ranked,
    scripts: report.scripts,
    scriptFailures: report.scriptFailures,
    dropped: report.dropped,
    tokensUsed: report.tokensUsed,
    callsMade: report.callsMade,
    fellBack: report.fellBackTo8B,
    budgetExhausted: report.budgetExhausted,
    note: report.note ?? null,
    diagnostics: diagnostics.map(summarizeDiagnostic),
    browserSession: browserSession ?? null,
  };
}

/** Linha de rodada que falhou (412/500): o painel mostra o que houve. */
export function buildStoreRunFailureRow(slot: string, error: string): StoreRunRow {
  return {
    slot,
    ok: false,
    error,
    collected: 0,
    ranked: [],
    scripts: [],
    scriptFailures: [],
    dropped: [],
    tokensUsed: {},
    callsMade: 0,
    fellBack: false,
    budgetExhausted: false,
    note: null,
    diagnostics: [],
    browserSession: null,
  };
}

function isMissingTableError(error: unknown): boolean {
  if (extractSqlState(error) === "42P01") return true;
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /relation "?(store_runs|store_run_requests)"? does not exist/i.test(text);
}

/**
 * Grava a rodada. Best-effort: NUNCA lança — falha vira
 * `{ persisted: false }` e a rodada segue (o artefato do Actions continua
 * sendo a cópia de emergência).
 */
export async function persistStoreRun(
  row: StoreRunRow
): Promise<{ persisted: boolean; id: string | null }> {
  try {
    const db = getDb();
    const inserted = await db
      .insert(storeRuns)
      .values(row)
      .returning({ id: storeRuns.id });
    return { persisted: true, id: inserted[0]?.id ?? null };
  } catch (error) {
    console.warn(
      "[storeRunHistory] persistir rodada falhou (rodada segue):",
      error instanceof Error ? error.message : "unknown"
    );
    return { persisted: false, id: null };
  }
}

export type StoreRunsListing = {
  tableExists: boolean;
  readError: boolean;
  runs: StoreRunRecord[];
};

/**
 * Últimas rodadas para o painel. Tabela ausente (migration 0048 não
 * aplicada) NÃO é erro: `tableExists: false` é o estado "ainda não
 * ativado" que o painel mostra. Outro erro de banco vira `readError`.
 */
export async function listStoreRuns(limit = 50): Promise<StoreRunsListing> {
  const clamped = Math.min(100, Math.max(1, Math.floor(limit) || 50));
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(storeRuns)
      .orderBy(desc(storeRuns.createdAt))
      .limit(clamped);
    const runs: StoreRunRecord[] = [];
    for (const row of rows) {
      const parsed = parseStoreRunRecord({
        ...row,
        createdAt:
          row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
      });
      if (parsed) runs.push(parsed);
    }
    return { tableExists: true, readError: false, runs };
  } catch (error) {
    if (isMissingTableError(error)) {
      return { tableExists: false, readError: false, runs: [] };
    }
    console.warn(
      "[storeRunHistory] leitura das rodadas falhou:",
      error instanceof Error ? error.message : "unknown"
    );
    return { tableExists: false, readError: true, runs: [] };
  }
}

export type StoreRunItemStatusPatch = Partial<StoreRunItemStatus>;
export type UpdateItemStatusResult =
  | { ok: true; itemStatus: Record<string, StoreRunItemStatus> }
  | { ok: false; code: "RUN_NOT_FOUND" | "ITEM_NOT_FOUND" | "INVALID_PATCH" | "TABLE_MISSING" | "UPDATE_FAILED" };

/** Valida o patch do painel; devolve o patch limpo ou null se inválido. */
export function sanitizeItemStatusPatch(
  patch: unknown
): StoreRunItemStatusPatch | null {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return null;
  const raw = patch as Record<string, unknown>;
  const clean: StoreRunItemStatusPatch = {};
  for (const field of ["chosen", "videoPosted", "scriptUsed"] as const) {
    if (field in raw) {
      if (typeof raw[field] !== "boolean") return null;
      clean[field] = raw[field];
    }
  }
  if ("affiliateLink" in raw) {
    if (typeof raw.affiliateLink !== "string") return null;
    const link = raw.affiliateLink.trim();
    if (link.length > 500) return null;
    if (link) {
      let parsed: URL;
      try {
        parsed = new URL(link);
      } catch {
        return null;
      }
      if (parsed.protocol !== "https:") return null;
    }
    clean.affiliateLink = link;
  }
  if ("executionState" in raw) {
    if (
      raw.executionState !== "pending" &&
      raw.executionState !== "approved" &&
      raw.executionState !== "rejected"
    ) {
      return null;
    }
    clean.executionState = raw.executionState;
  }
  if ("tag" in raw) {
    if (typeof raw.tag !== "string") return null;
    const tag = raw.tag.trim();
    // Etiqueta do gerador do ML: curta e sem espaço/caractere especial.
    if (tag.length > 64 || (tag && !/^[a-z0-9][a-z0-9_-]*$/i.test(tag))) return null;
    clean.tag = tag;
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

/**
 * Atualiza o status de UM produto de uma rodada (ação do painel).
 * A chave precisa existir no `ranked` ou nos `scripts` da rodada — o
 * painel não inventa item. Read-modify-write do jsonb: um único operador,
 * sem corrida realista; a escrita devolve o mapa inteiro atualizado.
 */
export async function updateStoreRunItemStatus(
  runId: string,
  key: string,
  patch: StoreRunItemStatusPatch
): Promise<UpdateItemStatusResult> {
  try {
    const db = getDb();
    const rows = await db.select().from(storeRuns).where(eq(storeRuns.id, runId)).limit(1);
    const row = rows[0];
    if (!row) return { ok: false, code: "RUN_NOT_FOUND" };
    const run = parseStoreRunRecord({
      ...row,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
    });
    if (!run) return { ok: false, code: "RUN_NOT_FOUND" };
    const knownKeys = new Set<string>([
      ...run.ranked.map((item) => storeRunItemKey(item)),
      ...run.scripts.map((script) => {
        const item = run.ranked.find((ranked) => ranked.title === script.product);
        return item ? storeRunItemKey(item) : script.product;
      }),
    ]);
    if (!knownKeys.has(key)) return { ok: false, code: "ITEM_NOT_FOUND" };
    const current = parseStoreRunItemStatus(run.itemStatus[key] ?? EMPTY_STORE_RUN_ITEM_STATUS);
    const merged: StoreRunItemStatus = { ...current, ...patch };
    // Invariante chosen ⇄ executionState, mesmo se o cliente mandar só um
    // dos dois (painel antigo mandava só `chosen`).
    if (patch.executionState !== undefined && patch.chosen === undefined) {
      merged.chosen = patch.executionState === "approved";
    } else if (patch.chosen !== undefined && patch.executionState === undefined) {
      merged.executionState = patch.chosen ? "approved" : "pending";
    }
    const itemStatus = { ...run.itemStatus, [key]: merged };
    await db.update(storeRuns).set({ itemStatus }).where(eq(storeRuns.id, runId));
    return { ok: true, itemStatus };
  } catch (error) {
    if (isMissingTableError(error)) return { ok: false, code: "TABLE_MISSING" };
    console.warn(
      "[storeRunHistory] atualizar status do item falhou:",
      error instanceof Error ? error.message : "unknown"
    );
    return { ok: false, code: "UPDATE_FAILED" };
  }
}

// ---------------------------------------------------------------------------
// Deduplicação das tentativas agendadas (frente do agendamento, 2026-12-11)
// ---------------------------------------------------------------------------

/**
 * Janela de deduplicação: uma rodada OK do mesmo slot dentro das últimas
 * 3h faz a tentativa agendada seguinte pular sem rodar. Os slots são
 * espaçados de 5h (09h/14h/19h), então 3h nunca bloqueia o slot
 * seguinte; as tentativas redundantes do schedule caem a ≤45 min uma da
 * outra e um disparo atrasado dentro da tolerância (≤2h59) também é
 * coberto. Rodada que FALHOU (`ok: false`) NÃO deduplica — a próxima
 * tentativa roda de novo, que é exatamente o ponto da redundância.
 * Rodada manual (painel/workflow_dispatch) nunca passa por aqui.
 */
export const STORE_RUN_DEDUPE_WINDOW_MS = 3 * 60 * 60 * 1000;

export type StoreRunDedupeRow = {
  slot: string;
  ok: boolean;
  createdAt: Date | string;
};

/** Decisão pura (testável sem banco): houve rodada OK recente deste slot? */
export function recentOkStoreRunAt(
  rows: StoreRunDedupeRow[],
  slot: string,
  now: Date,
  windowMs: number = STORE_RUN_DEDUPE_WINDOW_MS
): Date | null {
  const cutoff = now.getTime() - windowMs;
  let latest: Date | null = null;
  for (const row of rows) {
    if (row.slot !== slot || !row.ok) continue;
    const at = row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt);
    if (Number.isNaN(at.getTime()) || at.getTime() < cutoff) continue;
    if (!latest || at.getTime() > latest.getTime()) latest = at;
  }
  return latest;
}

/**
 * Consulta a deduplicação no Neon. Best-effort no sentido seguro: erro de
 * leitura ou tabela ausente devolve `null` (não deduplica) — a rodada
 * roda; nunca bloqueia uma rodada por falha da consulta.
 */
export async function recentOkStoreRun(
  slot: string,
  now: Date = new Date()
): Promise<Date | null> {
  try {
    const db = getDb();
    const rows = await db
      .select({ slot: storeRuns.slot, ok: storeRuns.ok, createdAt: storeRuns.createdAt })
      .from(storeRuns)
      .orderBy(desc(storeRuns.createdAt))
      .limit(20);
    return recentOkStoreRunAt(rows, slot, now);
  } catch (error) {
    if (!isMissingTableError(error)) {
      console.warn(
        "[storeRunHistory] consulta de deduplicação falhou (rodada segue):",
        error instanceof Error ? error.message : "unknown"
      );
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Pedidos de rodada manual (disparo imediato ou fila consumida pelo worker)
// ---------------------------------------------------------------------------

const DISPATCH_WORKFLOW_FILE = "browser-worker.yml";
const DISPATCH_REPOSITORY = "jadiel054/plutao-os";
const DISPATCH_TIMEOUT_MS = 10_000;

function getDispatchToken(): string | null {
  const token =
    process.env.PLUTAO_STORE_DISPATCH_TOKEN?.trim() ||
    process.env.ARTEMIS_GH_PAT?.trim() ||
    process.env.GITHUB_TOKEN?.trim();
  return token || null;
}

export function isStoreDispatchConfigured(): boolean {
  return getDispatchToken() !== null;
}

/**
 * Dispara o browser-worker agora via workflow_dispatch (slot explícito).
 * Só é chamado com token configurado; erro do GitHub vira
 * `{ dispatched: false, error }` e o chamador cai para a fila — o painel
 * é avisado do modo real, nunca de um disparo que não aconteceu.
 */
export async function dispatchStoreRun(
  slot: StoreRunSlotId
): Promise<{ dispatched: boolean; error?: string }> {
  const token = getDispatchToken();
  if (!token) return { dispatched: false, error: "DISPATCH_TOKEN_NOT_CONFIGURED" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DISPATCH_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://api.github.com/repos/${DISPATCH_REPOSITORY}/actions/workflows/${DISPATCH_WORKFLOW_FILE}/dispatches`,
      {
        method: "POST",
        signal: controller.signal,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "Plutao-OS-BotLoja",
        },
        body: JSON.stringify({ ref: "main", inputs: { slot } }),
      }
    );
    if (!response.ok) {
      return { dispatched: false, error: `GITHUB_DISPATCH_HTTP_${response.status}` };
    }
    return { dispatched: true };
  } catch (error) {
    const message =
      error instanceof Error && error.name === "AbortError"
        ? "GITHUB_DISPATCH_TIMEOUT"
        : "GITHUB_DISPATCH_FAILED";
    return { dispatched: false, error: message };
  } finally {
    clearTimeout(timeout);
  }
}

export async function createStoreRunRequest(
  slot: StoreRunSlotId,
  status: "pending" | "dispatched"
): Promise<StoreRunRequestRecord | null> {
  try {
    const db = getDb();
    const inserted = await db
      .insert(storeRunRequests)
      .values({ slot, status })
      .returning();
    const row = inserted[0];
    if (!row) return null;
    return {
      id: row.id,
      slot: row.slot,
      status: row.status,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      consumedAt:
        row.consumedAt instanceof Date ? row.consumedAt.toISOString() : row.consumedAt,
    };
  } catch (error) {
    console.warn(
      "[storeRunHistory] registrar pedido de rodada falhou:",
      error instanceof Error ? error.message : "unknown"
    );
    return null;
  }
}

export async function listPendingStoreRunRequests(): Promise<StoreRunRequestRecord[]> {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(storeRunRequests)
      .where(eq(storeRunRequests.status, "pending"))
      .orderBy(storeRunRequests.createdAt)
      .limit(20);
    return rows.map((row) => ({
      id: row.id,
      slot: row.slot,
      status: row.status,
      createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      consumedAt:
        row.consumedAt instanceof Date ? row.consumedAt.toISOString() : row.consumedAt,
    }));
  } catch (error) {
    if (!isMissingTableError(error)) {
      console.warn(
        "[storeRunHistory] leitura dos pedidos pendentes falhou:",
        error instanceof Error ? error.message : "unknown"
      );
    }
    return [];
  }
}

export async function markStoreRunRequestsConsumed(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  try {
    const db = getDb();
    await db
      .update(storeRunRequests)
      .set({ status: "consumed", consumedAt: new Date() })
      .where(inArray(storeRunRequests.id, ids));
  } catch (error) {
    console.warn(
      "[storeRunHistory] marcar pedidos como consumidos falhou:",
      error instanceof Error ? error.message : "unknown"
    );
  }
}
