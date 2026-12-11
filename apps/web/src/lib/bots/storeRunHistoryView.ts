/**
 * Bot Loja — tipos e leitura do histórico de rodadas para o painel
 * (/bots/loja). Client-safe: nenhum import de banco/servidor aqui; o
 * servidor (`storeRunHistory.ts`) produz estes formatos e o cliente valida
 * o payload com os parsers defensivos abaixo (mesmo padrão de
 * `computerSessionHealthView.ts`).
 */

export type StoreRunSlotId = "triage" | "ranking" | "closing";

export const STORE_RUN_SLOT_LABELS: Record<StoreRunSlotId, string> = {
  triage: "Triagem (9h)",
  ranking: "Ranking + roteiros (14h)",
  closing: "Fechamento (19h)",
};

export function storeRunSlotLabel(slot: string): string {
  return STORE_RUN_SLOT_LABELS[slot as StoreRunSlotId] ?? slot;
}

export type StoreRunRankedItem = {
  title: string;
  price: number;
  source?: string;
  sold?: number;
  rating?: number;
  url?: string;
  score: number;
  reasons: string[];
};

export type StoreRunScript = {
  product: string;
  script: string;
};

export type StoreRunDiagnostic = {
  niche: string;
  source?: string;
  collected?: number;
  scraperTotalCount?: number;
  priceMatches?: number;
  blockedByWall?: boolean;
  looksLikeVerification?: boolean;
  error?: string;
};

/**
 * Status operável de um produto do top 5 (ações do painel). A chave no
 * mapa `itemStatus` é a URL do produto — ou o título, quando a coleta não
 * trouxe URL (coleta por navegador). Ver `storeRunItemKey`.
 */
export type StoreRunItemStatus = {
  /** Jadiel escolheu este produto para divulgar. */
  chosen: boolean;
  /** Link de afiliado gerado no portal do ML (colado no painel). */
  affiliateLink: string;
  /** Vídeo do produto já postado. */
  videoPosted: boolean;
  /** Roteiro deste produto já usado (gravado/postado). */
  scriptUsed: boolean;
};

export const EMPTY_STORE_RUN_ITEM_STATUS: StoreRunItemStatus = {
  chosen: false,
  affiliateLink: "",
  videoPosted: false,
  scriptUsed: false,
};

export function storeRunItemKey(item: { title: string; url?: string }): string {
  return item.url?.trim() ? item.url.trim() : item.title;
}

export type StoreRunRecord = {
  id: string;
  slot: string;
  ok: boolean;
  error: string | null;
  collected: number;
  ranked: StoreRunRankedItem[];
  scripts: StoreRunScript[];
  scriptFailures: string[];
  dropped: string[];
  tokensUsed: Record<string, number>;
  callsMade: number;
  fellBack: boolean;
  budgetExhausted: boolean;
  note: string | null;
  diagnostics: StoreRunDiagnostic[];
  browserSession: {
    restored?: boolean;
    persisted?: boolean;
    loadError?: string;
    persistError?: string;
  } | null;
  itemStatus: Record<string, StoreRunItemStatus>;
  createdAt: string;
};

export type StoreRunRequestRecord = {
  id: string;
  slot: string;
  status: string;
  createdAt: string;
  consumedAt: string | null;
};

export type StoreRunsPayload = {
  /** false = migration 0048 ainda não aplicada (estado honesto, não erro). */
  tableExists: boolean;
  /** true = erro de leitura no banco (painel mostra "erro ao ler"). */
  readError: boolean;
  /** true = token de disparo configurado: "rodar agora" dispara na hora. */
  dispatchConfigured: boolean;
  runs: StoreRunRecord[];
  pendingRequests: StoreRunRequestRecord[];
};

export type StoreRunsClientError = {
  code: string;
  message: string;
  retryable: boolean;
  reference: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

export function parseStoreRunItemStatus(value: unknown): StoreRunItemStatus {
  if (!isRecord(value)) return { ...EMPTY_STORE_RUN_ITEM_STATUS };
  return {
    chosen: value.chosen === true,
    affiliateLink: asString(value.affiliateLink),
    videoPosted: value.videoPosted === true,
    scriptUsed: value.scriptUsed === true,
  };
}

function parseRanked(value: unknown): StoreRunRankedItem[] {
  if (!Array.isArray(value)) return [];
  const items: StoreRunRankedItem[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.title !== "string") continue;
    items.push({
      title: entry.title,
      price: asNumber(entry.price),
      source: typeof entry.source === "string" ? entry.source : undefined,
      sold: asOptionalNumber(entry.sold),
      rating: asOptionalNumber(entry.rating),
      url: typeof entry.url === "string" && entry.url ? entry.url : undefined,
      score: asNumber(entry.score),
      reasons: asStringArray(entry.reasons),
    });
  }
  return items;
}

function parseScripts(value: unknown): StoreRunScript[] {
  if (!Array.isArray(value)) return [];
  const scripts: StoreRunScript[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.product !== "string") continue;
    scripts.push({ product: entry.product, script: asString(entry.script) });
  }
  return scripts;
}

function parseDiagnostics(value: unknown): StoreRunDiagnostic[] {
  if (!Array.isArray(value)) return [];
  const diagnostics: StoreRunDiagnostic[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.niche !== "string") continue;
    diagnostics.push({
      niche: entry.niche,
      source: typeof entry.source === "string" ? entry.source : undefined,
      collected: asOptionalNumber(entry.collected),
      scraperTotalCount: asOptionalNumber(entry.scraperTotalCount),
      priceMatches: asOptionalNumber(entry.priceMatches),
      blockedByWall: entry.blockedByWall === true ? true : undefined,
      looksLikeVerification: entry.looksLikeVerification === true ? true : undefined,
      error: typeof entry.error === "string" && entry.error ? entry.error : undefined,
    });
  }
  return diagnostics;
}

function parseTokensUsed(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const tokens: Record<string, number> = {};
  for (const [model, used] of Object.entries(value)) {
    if (typeof used === "number" && Number.isFinite(used)) tokens[model] = used;
  }
  return tokens;
}

function parseItemStatusMap(value: unknown): Record<string, StoreRunItemStatus> {
  if (!isRecord(value)) return {};
  const map: Record<string, StoreRunItemStatus> = {};
  for (const [key, status] of Object.entries(value)) {
    map[key] = parseStoreRunItemStatus(status);
  }
  return map;
}

export function parseStoreRunRecord(value: unknown): StoreRunRecord | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.slot !== "string") {
    return null;
  }
  const browserSession = isRecord(value.browserSession)
    ? {
        restored: value.browserSession.restored === true,
        persisted: value.browserSession.persisted === true,
        loadError:
          typeof value.browserSession.loadError === "string"
            ? value.browserSession.loadError
            : undefined,
        persistError:
          typeof value.browserSession.persistError === "string"
            ? value.browserSession.persistError
            : undefined,
      }
    : null;
  return {
    id: value.id,
    slot: value.slot,
    ok: value.ok === true,
    error: typeof value.error === "string" && value.error ? value.error : null,
    collected: asNumber(value.collected),
    ranked: parseRanked(value.ranked),
    scripts: parseScripts(value.scripts),
    scriptFailures: asStringArray(value.scriptFailures),
    dropped: asStringArray(value.dropped),
    tokensUsed: parseTokensUsed(value.tokensUsed),
    callsMade: asNumber(value.callsMade),
    fellBack: value.fellBack === true,
    budgetExhausted: value.budgetExhausted === true,
    note: typeof value.note === "string" && value.note ? value.note : null,
    diagnostics: parseDiagnostics(value.diagnostics),
    browserSession,
    itemStatus: parseItemStatusMap(value.itemStatus),
    createdAt: asString(value.createdAt),
  };
}

function parseRequestRecord(value: unknown): StoreRunRequestRecord | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.slot !== "string") {
    return null;
  }
  return {
    id: value.id,
    slot: value.slot,
    status: asString(value.status) || "pending",
    createdAt: asString(value.createdAt),
    consumedAt: typeof value.consumedAt === "string" ? value.consumedAt : null,
  };
}

/** Valida o corpo de GET /api/bots/store/runs; null = resposta inesperada. */
export function parseStoreRunsBody(body: unknown): StoreRunsPayload | null {
  if (!isRecord(body) || body.ok !== true || !isRecord(body.store)) return null;
  const store = body.store;
  const runs: StoreRunRecord[] = [];
  if (Array.isArray(store.runs)) {
    for (const entry of store.runs) {
      const run = parseStoreRunRecord(entry);
      if (run) runs.push(run);
    }
  }
  const pendingRequests: StoreRunRequestRecord[] = [];
  if (Array.isArray(store.pendingRequests)) {
    for (const entry of store.pendingRequests) {
      const request = parseRequestRecord(entry);
      if (request) pendingRequests.push(request);
    }
  }
  return {
    tableExists: store.tableExists === true,
    readError: store.readError === true,
    dispatchConfigured: store.dispatchConfigured === true,
    runs,
    pendingRequests,
  };
}

export function parseStoreRunsErrorBody(status: number, body: unknown): StoreRunsClientError {
  if (isRecord(body) && typeof body.code === "string") {
    return {
      code: body.code,
      message: asString(body.message) || "Não foi possível ler as rodadas do Bot Loja.",
      retryable: body.retryable === true,
      reference: typeof body.reference === "string" ? body.reference : null,
    };
  }
  return {
    code: `HTTP_${status}`,
    message: "Não foi possível ler as rodadas do Bot Loja.",
    retryable: status >= 500,
    reference: null,
  };
}

export type StoreRunFilter = {
  slot: "all" | StoreRunSlotId;
  status: "all" | "ok" | "failed";
  /** Busca livre: casa título de produto ranqueado ou roteiro. */
  query: string;
  period: "all" | "today" | "7d" | "30d";
};

/**
 * Filtro do histórico no cliente (as últimas dezenas de rodadas já vêm no
 * payload; 3 rodadas/dia não pede busca no servidor ainda).
 */
export function filterStoreRuns(
  runs: StoreRunRecord[],
  filter: StoreRunFilter,
  now: Date = new Date()
): StoreRunRecord[] {
  const query = filter.query.trim().toLowerCase();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const periodStart =
    filter.period === "today"
      ? startOfToday
      : filter.period === "7d"
        ? now.getTime() - 7 * 24 * 60 * 60 * 1000
        : filter.period === "30d"
          ? now.getTime() - 30 * 24 * 60 * 60 * 1000
          : null;
  return runs.filter((run) => {
    if (filter.slot !== "all" && run.slot !== filter.slot) return false;
    if (filter.status === "ok" && !run.ok) return false;
    if (filter.status === "failed" && run.ok) return false;
    if (periodStart !== null) {
      const created = new Date(run.createdAt).getTime();
      if (!Number.isFinite(created) || created < periodStart) return false;
    }
    if (query) {
      const haystack = [
        ...run.ranked.map((item) => item.title),
        ...run.scripts.map((script) => script.product),
      ]
        .join("\n")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}
