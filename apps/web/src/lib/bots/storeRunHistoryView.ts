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
  /**
   * Matéria-prima de execução (F1): foto, vendedor, desconto, parcelas.
   * Ausentes em rodadas antigas — o painel degrada sem quebrar.
   */
  externalId?: string;
  productId?: string;
  imageUrl?: string;
  sellerName?: string;
  sellerOfficialStore?: boolean;
  previousPrice?: number;
  discountPercent?: number;
  installments?: { count: number; amount: number; interestFree?: boolean };
};

export type StoreRunScript = {
  product: string;
  script: string;
  /** Legenda pronta (hashtags + #publi + preço datado); ausente = antiga/sem legenda. */
  caption?: string;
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
 * Estado de execução de um produto na fila do executor (F1):
 * `pending` aguardando decisão, `approved` entra no lote de links,
 * `rejected` descartado nesta rodada.
 */
export type StoreItemExecutionState = "pending" | "approved" | "rejected";

export const STORE_ITEM_EXECUTION_STATES: StoreItemExecutionState[] = [
  "pending",
  "approved",
  "rejected",
];

/**
 * Status operável de um produto do top 5 (ações do painel). A chave no
 * mapa `itemStatus` é a URL do produto — ou o título, quando a coleta não
 * trouxe URL (coleta por navegador). Ver `storeRunItemKey`.
 */
export type StoreRunItemStatus = {
  /** Jadiel escolheu este produto para divulgar (legado; ver executionState). */
  chosen: boolean;
  /** Link de afiliado gerado no portal do ML (colado no painel). */
  affiliateLink: string;
  /** Vídeo do produto já postado. */
  videoPosted: boolean;
  /** Roteiro deste produto já usado (gravado/postado). */
  scriptUsed: boolean;
  /** Decisão na fila de execução (F1). */
  executionState: StoreItemExecutionState;
  /**
   * Etiqueta aplicada no gerador de links do ML para esta rodada
   * (ex.: "plutao-20261212-ranking") — é por ela que o painel de
   * métricas do ML agrupa cliques/pedidos (livro de conversão, F6).
   */
  tag: string;
};

export const EMPTY_STORE_RUN_ITEM_STATUS: StoreRunItemStatus = {
  chosen: false,
  affiliateLink: "",
  videoPosted: false,
  scriptUsed: false,
  executionState: "pending",
  tag: "",
};

/** Aprovado + link presente = pronto para anunciar. */
export function isReadyToAnnounce(status: StoreRunItemStatus): boolean {
  return status.executionState === "approved" && status.affiliateLink.trim() !== "";
}

/**
 * Etiqueta determinística da rodada (data em America/Sao_Paulo + slot).
 * É o valor para usar no gerador de links do ML e o agrupador futuro do
 * livro de conversão. Função pura.
 */
export function storeRunTag(run: { slot: string; createdAt: string }): string {
  const date = new Date(run.createdAt);
  const parts = Number.isNaN(date.getTime())
    ? null
    : new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
        .format(date)
        .replaceAll("-", "");
  return `plutao-${parts ?? "sem-data"}-${run.slot}`;
}

export type StoreBatchEntry = { key: string; title: string; url: string };

/**
 * Produtos aprovados com URL, na ordem do ranking — é a ordem das URLs
 * copiadas para o gerador do ML e a ordem esperada dos links colados de
 * volta. Aprovado sem URL fica fora (painel avisa a diferença).
 */
export function approvedBatchEntries(run: StoreRunRecord): StoreBatchEntry[] {
  const entries: StoreBatchEntry[] = [];
  for (const item of run.ranked) {
    const key = storeRunItemKey(item);
    const status = run.itemStatus[key] ?? EMPTY_STORE_RUN_ITEM_STATUS;
    if (status.executionState !== "approved") continue;
    if (!item.url?.trim()) continue;
    entries.push({ key, title: item.title, url: item.url.trim() });
  }
  return entries;
}

export type DistributeBatchLinksResult =
  | { ok: true; updates: Array<{ key: string; affiliateLink: string; tag: string }> }
  | { ok: false; error: string };

/**
 * Distribui os links colados do gerador do ML entre os aprovados, por
 * ordem. Valida: um link por linha (linhas vazias ignoradas), todos
 * https, quantidade EXATA igual à de aprovados com URL — qualquer
 * divergência devolve erro claro e nada é distribuído (nunca casa link
 * com produto errado em silêncio). Função pura.
 */
export function distributeBatchLinks(
  run: StoreRunRecord,
  pastedText: string
): DistributeBatchLinksResult {
  const entries = approvedBatchEntries(run);
  if (entries.length === 0) {
    return {
      ok: false,
      error: "Nenhum produto aprovado com URL nesta rodada — aprove ao menos um antes de distribuir links.",
    };
  }
  const links = pastedText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (links.length !== entries.length) {
    return {
      ok: false,
      error: `Quantidade não bate: ${entries.length} produto(s) aprovado(s), mas ${links.length} link(s) colado(s). Cole um link por linha, na mesma ordem das URLs copiadas.`,
    };
  }
  for (const [index, link] of links.entries()) {
    let parsed: URL;
    try {
      parsed = new URL(link);
    } catch {
      return { ok: false, error: `Linha ${index + 1} não é uma URL válida: "${link.slice(0, 80)}"` };
    }
    if (parsed.protocol !== "https:") {
      return { ok: false, error: `Linha ${index + 1} não é https: "${link.slice(0, 80)}"` };
    }
    if (link.length > 500) {
      return { ok: false, error: `Linha ${index + 1} é longa demais para um link de afiliado.` };
    }
  }
  const tag = storeRunTag(run);
  return {
    ok: true,
    updates: entries.map((entry, index) => ({
      key: entry.key,
      affiliateLink: links[index],
      tag,
    })),
  };
}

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
  const chosen = value.chosen === true;
  // Compatibilidade: status antigo não tem executionState — produto que o
  // Jadiel já tinha marcado como escolhido entra como aprovado, não volta
  // para a fila como se nunca tivesse sido decidido.
  const executionState = STORE_ITEM_EXECUTION_STATES.includes(
    value.executionState as StoreItemExecutionState
  )
    ? (value.executionState as StoreItemExecutionState)
    : chosen
      ? "approved"
      : "pending";
  return {
    chosen,
    affiliateLink: asString(value.affiliateLink),
    videoPosted: value.videoPosted === true,
    scriptUsed: value.scriptUsed === true,
    executionState,
    tag: asString(value.tag),
  };
}

function parseInstallments(
  value: unknown
): { count: number; amount: number; interestFree?: boolean } | undefined {
  if (!isRecord(value)) return undefined;
  const count = asOptionalNumber(value.count);
  const amount = asOptionalNumber(value.amount);
  if (count === undefined || count < 2 || amount === undefined || amount <= 0) {
    return undefined;
  }
  return {
    count: Math.floor(count),
    amount,
    ...(value.interestFree === true ? { interestFree: true } : {}),
  };
}

function asHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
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
      externalId:
        typeof entry.externalId === "string" && entry.externalId
          ? entry.externalId
          : undefined,
      productId:
        typeof entry.productId === "string" && entry.productId ? entry.productId : undefined,
      imageUrl: asHttpsUrl(entry.imageUrl),
      sellerName:
        typeof entry.sellerName === "string" && entry.sellerName
          ? entry.sellerName
          : undefined,
      sellerOfficialStore: entry.sellerOfficialStore === true ? true : undefined,
      previousPrice: asOptionalNumber(entry.previousPrice),
      discountPercent: asOptionalNumber(entry.discountPercent),
      installments: parseInstallments(entry.installments),
    });
  }
  return items;
}

function parseScripts(value: unknown): StoreRunScript[] {
  if (!Array.isArray(value)) return [];
  const scripts: StoreRunScript[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.product !== "string") continue;
    scripts.push({
      product: entry.product,
      script: asString(entry.script),
      caption:
        typeof entry.caption === "string" && entry.caption ? entry.caption : undefined,
    });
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

// ---------------------------------------------------------------------------
// Próxima rodada agendada (F2: o espaço do bot mostra "próxima rodada às…")
// ---------------------------------------------------------------------------

export type StoreNextSlot = {
  slotId: StoreRunSlotId;
  label: string;
  /** Instante UTC (ISO) do próximo horário do slot. */
  atIso: string;
};

const STORE_SLOT_WALL_TIMES: Array<{ slotId: StoreRunSlotId; label: string; hour: number }> = [
  { slotId: "triage", label: "Triagem", hour: 9 },
  { slotId: "ranking", label: "Ranking", hour: 14 },
  { slotId: "closing", label: "Fechamento", hour: 19 },
];

const STORE_ACTIVITY_TIMEZONE = "America/Sao_Paulo";

/** Partes de parede (ano/mês/dia/hora/min/seg) de um instante no fuso. */
function wallPartsInTimeZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
  };
}

/**
 * Converte um horário de parede (data + hora cheia) no fuso para o
 * instante UTC, calculando o deslocamento via Intl — sem hardcodar
 * offset (o Brasil não tem horário de verão desde 2019, mas a conversão
 * continua correta se isso mudar). Duas passadas bastam: a primeira
 * estima o deslocamento, a segunda corrige perto de transições.
 */
function wallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  timeZone: string
): Date {
  const targetWallAsUtc = Date.UTC(year, month - 1, day, hour, 0, 0);
  let utc = targetWallAsUtc;
  for (let i = 0; i < 2; i += 1) {
    const wall = wallPartsInTimeZone(new Date(utc), timeZone);
    const wallAsUtc = Date.UTC(
      wall.year,
      wall.month - 1,
      wall.day,
      wall.hour,
      wall.minute,
      wall.second
    );
    const diff = targetWallAsUtc - wallAsUtc;
    if (diff === 0) break;
    utc += diff;
  }
  return new Date(utc);
}

/**
 * Próximo horário de rodada (9h/14h/19h America/Sao_Paulo) ESTRITAMENTE
 * depois de `now`: exatamente às 9:00, a próxima é o ranking das 14h;
 * depois das 19h, a triagem de amanhã às 9h. Função pura.
 */
export function nextStoreSlot(now: Date = new Date()): StoreNextSlot {
  const today = wallPartsInTimeZone(now, STORE_ACTIVITY_TIMEZONE);
  for (let dayOffset = 0; dayOffset <= 1; dayOffset += 1) {
    // Normaliza o dia (virada de mês/ano) via aritmética UTC.
    const normalized = new Date(Date.UTC(today.year, today.month - 1, today.day + dayOffset));
    const year = normalized.getUTCFullYear();
    const month = normalized.getUTCMonth() + 1;
    const day = normalized.getUTCDate();
    for (const slot of STORE_SLOT_WALL_TIMES) {
      const at = wallTimeToUtc(year, month, day, slot.hour, STORE_ACTIVITY_TIMEZONE);
      if (at.getTime() > now.getTime()) {
        return { slotId: slot.slotId, label: slot.label, atIso: at.toISOString() };
      }
    }
  }
  // Inatingível: amanhã às 9h é sempre depois de `now`.
  throw new Error("nextStoreSlot: nenhum slot futuro encontrado");
}
