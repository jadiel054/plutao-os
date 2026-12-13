/**
 * Livro de conversão do Bot Loja (F6 do executor) — tipos e lógica pura
 * client-safe.
 *
 * O ML não tem API/webhook de afiliado: cliques/pedidos/comissão por
 * etiqueta só existem no painel Afiliados e Criadores → Métricas. O
 * Jadiel lança os 4 números 1x/semana (aba Conversão) e este módulo
 * transforma o livro em: resumo por etiqueta, sinais de aprendizado
 * para o ranking e sugestão fundamentada de revisão de mandato.
 *
 * Regra de honestidade que atravessa tudo: ausência de lançamento
 * NUNCA é venda zero. Sem entradas, os sinais vêm vazios e o ranking se
 * comporta exatamente como antes da F6.
 */

export type ConversionChannel = "instagram" | "youtube" | "geral";

export const CONVERSION_CHANNELS: Array<{ id: ConversionChannel; label: string }> = [
  { id: "geral", label: "Geral (etiqueta usada em tudo)" },
  { id: "instagram", label: "Instagram" },
  { id: "youtube", label: "YouTube" },
];

export function conversionChannelLabel(channel: string): string {
  return CONVERSION_CHANNELS.find((c) => c.id === channel)?.label ?? channel;
}

export type StoreConversionEntry = {
  id: string;
  tag: string;
  channel: ConversionChannel;
  /** YYYY-MM-DD (America/Sao_Paulo), inclusive. */
  periodStart: string;
  periodEnd: string;
  clicks: number;
  orders: number;
  commissionCents: number;
  note: string | null;
  createdAt: string;
  updatedAt: string;
};

export type StoreConversionInput = {
  tag: string;
  channel: ConversionChannel;
  periodStart: string;
  periodEnd: string;
  clicks: number;
  orders: number;
  commissionCents: number;
  note: string | null;
};

/** Contexto de uma etiqueta conhecida (cruzamento rodada/produtos/publicações). */
export type StoreConversionTagContext = {
  tag: string;
  /** Rodada de origem, quando a etiqueta veio de uma rodada gravada. */
  slot: string | null;
  runCreatedAt: string | null;
  /** Produtos aprovados com link sob esta etiqueta. */
  products: Array<{ title: string; price: number }>;
  /** Publicações registradas dos vídeos desta etiqueta, por canal. */
  publications: { instagram: number; youtube: number };
};

export type StoreConversionPayload = {
  tableExists: boolean;
  entries: StoreConversionEntry[];
  knownTags: StoreConversionTagContext[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

export function parseConversionChannel(value: unknown): ConversionChannel {
  return value === "instagram" || value === "youtube" ? value : "geral";
}

export function parseStoreConversionEntry(value: unknown): StoreConversionEntry | null {
  const raw = asRecord(value);
  if (!raw || typeof raw.id !== "string" || typeof raw.tag !== "string") return null;
  if (typeof raw.periodStart !== "string" || typeof raw.periodEnd !== "string") return null;
  return {
    id: raw.id,
    tag: raw.tag,
    channel: parseConversionChannel(raw.channel),
    periodStart: raw.periodStart,
    periodEnd: raw.periodEnd,
    clicks: asNonNegativeInt(raw.clicks),
    orders: asNonNegativeInt(raw.orders),
    commissionCents: asNonNegativeInt(raw.commissionCents),
    note: typeof raw.note === "string" && raw.note.trim() ? raw.note : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

/** Parser defensivo do GET /api/bots/store/conversion. Pura. */
export function parseStoreConversionBody(body: unknown): StoreConversionPayload {
  const raw = asRecord(body);
  if (!raw) return { tableExists: false, entries: [], knownTags: [] };
  const entries = Array.isArray(raw.entries)
    ? raw.entries
        .map(parseStoreConversionEntry)
        .filter((entry): entry is StoreConversionEntry => entry !== null)
    : [];
  const knownTags: StoreConversionTagContext[] = [];
  if (Array.isArray(raw.knownTags)) {
    for (const item of raw.knownTags) {
      const tagRaw = asRecord(item);
      if (!tagRaw || typeof tagRaw.tag !== "string" || !tagRaw.tag) continue;
      const products = Array.isArray(tagRaw.products)
        ? tagRaw.products.flatMap((product) => {
            const productRaw = asRecord(product);
            if (!productRaw || typeof productRaw.title !== "string") return [];
            return [
              {
                title: productRaw.title,
                price: typeof productRaw.price === "number" ? productRaw.price : 0,
              },
            ];
          })
        : [];
      const publicationsRaw = asRecord(tagRaw.publications);
      knownTags.push({
        tag: tagRaw.tag,
        slot: typeof tagRaw.slot === "string" ? tagRaw.slot : null,
        runCreatedAt:
          typeof tagRaw.runCreatedAt === "string" ? tagRaw.runCreatedAt : null,
        products,
        publications: {
          instagram: asNonNegativeInt(publicationsRaw?.instagram),
          youtube: asNonNegativeInt(publicationsRaw?.youtube),
        },
      });
    }
  }
  return { tableExists: raw.tableExists === true, entries, knownTags };
}

// ---------------------------------------------------------------------------
// Validação do lançamento
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateString(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Hoje em America/Sao_Paulo como YYYY-MM-DD. */
export function todayInSaoPaulo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * "12,34" / "12.34" / "R$ 12,34" / 12.34 → centavos. Null quando não é
 * um valor monetário legível. Pura.
 */
export function parseMoneyToCents(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
  }
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/R\$/gi, "").trim().replace(/\s/g, "");
  if (!cleaned) return null;
  // pt-BR: 1.234,56 (ponto milhar, vírgula decimal) ou 12,34 ou 12.34.
  const normalized = cleaned.includes(",")
    ? cleaned.replace(/\./g, "").replace(",", ".")
    : cleaned;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null;
}

export function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

export type ValidateConversionResult =
  | { ok: true; input: StoreConversionInput }
  | { ok: false; error: string };

/**
 * Valida o lançamento do formulário com erro em pt-BR (nada é gravado
 * quando inválido). Aceita `commissionReais` (texto do formulário) ou
 * `commissionCents`. Pura.
 */
export function validateStoreConversionInput(
  body: unknown,
  now: Date = new Date()
): ValidateConversionResult {
  const raw = asRecord(body);
  if (!raw) return { ok: false, error: "Lançamento vazio. Preencha os números do painel do ML." };

  const tag = typeof raw.tag === "string" ? raw.tag.trim() : "";
  if (!tag) return { ok: false, error: "Informe a etiqueta usada no gerador de links do ML." };
  if (tag.length > 80 || /\s/.test(tag)) {
    return { ok: false, error: "Etiqueta inválida: sem espaços, até 80 caracteres." };
  }

  const periodStart = typeof raw.periodStart === "string" ? raw.periodStart.trim() : "";
  const periodEnd = typeof raw.periodEnd === "string" ? raw.periodEnd.trim() : "";
  if (!isValidDateString(periodStart) || !isValidDateString(periodEnd)) {
    return { ok: false, error: "Período inválido: informe início e fim (data do painel do ML)." };
  }
  if (periodStart > periodEnd) {
    return { ok: false, error: "O início do período é depois do fim. Confira as datas." };
  }
  if (periodEnd > todayInSaoPaulo(now)) {
    return {
      ok: false,
      error: "O fim do período está no futuro. Lance só o que o painel do ML já mostra.",
    };
  }

  const clicks = raw.clicks;
  const orders = raw.orders;
  if (
    typeof clicks !== "number" || !Number.isInteger(clicks) || clicks < 0 || clicks > 1_000_000 ||
    typeof orders !== "number" || !Number.isInteger(orders) || orders < 0 || orders > 1_000_000
  ) {
    return { ok: false, error: "Cliques e pedidos precisam ser números inteiros (0 ou mais)." };
  }

  const commissionCents =
    raw.commissionCents !== undefined
      ? typeof raw.commissionCents === "number" &&
        Number.isInteger(raw.commissionCents) &&
        raw.commissionCents >= 0
        ? raw.commissionCents
        : null
      : parseMoneyToCents(raw.commissionReais ?? 0);
  if (commissionCents === null || commissionCents > 10_000_000) {
    return { ok: false, error: "Comissão inválida: use um valor como 12,34." };
  }
  if (orders === 0 && commissionCents > 0) {
    return {
      ok: false,
      error: "Comissão sem pedido não fecha: confira pedidos e comissão no painel do ML.",
    };
  }

  const note =
    typeof raw.note === "string" && raw.note.trim()
      ? raw.note.trim().slice(0, 300)
      : null;

  return {
    ok: true,
    input: {
      tag,
      channel: parseConversionChannel(raw.channel),
      periodStart,
      periodEnd,
      clicks,
      orders,
      commissionCents,
      note,
    },
  };
}

// ---------------------------------------------------------------------------
// Resumos
// ---------------------------------------------------------------------------

export type ConversionTotals = {
  clicks: number;
  orders: number;
  commissionCents: number;
  entries: number;
};

export function sumConversion(entries: StoreConversionEntry[]): ConversionTotals {
  const totals: ConversionTotals = { clicks: 0, orders: 0, commissionCents: 0, entries: 0 };
  for (const entry of entries) {
    totals.clicks += entry.clicks;
    totals.orders += entry.orders;
    totals.commissionCents += entry.commissionCents;
    totals.entries += 1;
  }
  return totals;
}

export type ConversionTagSummary = ConversionTotals & {
  tag: string;
  channels: ConversionChannel[];
  lastPeriodEnd: string;
};

/** Totais por etiqueta (todas as entradas dela), melhor comissão primeiro. */
export function summarizeConversionByTag(
  entries: StoreConversionEntry[]
): ConversionTagSummary[] {
  const byTag = new Map<string, StoreConversionEntry[]>();
  for (const entry of entries) {
    const group = byTag.get(entry.tag);
    if (group) group.push(entry);
    else byTag.set(entry.tag, [entry]);
  }
  return [...byTag.entries()]
    .map(([tag, group]) => ({
      tag,
      ...sumConversion(group),
      channels: [...new Set(group.map((entry) => entry.channel))],
      lastPeriodEnd: group.map((entry) => entry.periodEnd).sort().at(-1) ?? "",
    }))
    .sort((a, b) => b.commissionCents - a.commissionCents || b.orders - a.orders);
}

/**
 * "Essa semana" honesto: lançamentos cujo período TERMINA nos últimos
 * `days` dias (o período lido no ML pode ser maior que a semana — o
 * rótulo na UI/chat diz isso). Sem lançamento recente → zeros com
 * `entries: 0`, e quem exibe diz "sem lançamento", não "vendeu zero".
 */
export function recentConversionSummary(
  entries: StoreConversionEntry[],
  now: Date = new Date(),
  days = 7
): ConversionTotals & { bestTag: string | null } {
  const today = todayInSaoPaulo(now);
  const cutoff = new Date(`${today}T12:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - (days - 1));
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  const recent = entries.filter(
    (entry) => entry.periodEnd >= cutoffStr && entry.periodEnd <= today
  );
  const byTag = summarizeConversionByTag(recent);
  return {
    ...sumConversion(recent),
    bestTag: byTag.find((summary) => summary.orders > 0)?.tag ?? null,
  };
}

// ---------------------------------------------------------------------------
// Aprendizado para o ranking
// ---------------------------------------------------------------------------

export type PriceBand = "ate-49" | "49-99" | "99-199" | "199-mais";

export const PRICE_BAND_LABELS: Record<PriceBand, string> = {
  "ate-49": "até R$ 49",
  "49-99": "R$ 49–99",
  "99-199": "R$ 99–199",
  "199-mais": "R$ 199+",
};

export function priceBand(price: number): PriceBand {
  if (price < 49) return "ate-49";
  if (price < 99) return "49-99";
  if (price <= 199) return "99-199";
  return "199-mais";
}

/**
 * Identidade do produto para aprendizado: id do anúncio/produto quando
 * a coleta traz; senão o título normalizado. A mesma chave é usada ao
 * montar os sinais (produtos das etiquetas) e ao pontuar a coleta nova.
 */
export function storeProductLearningKey(product: {
  externalId?: string;
  productId?: string;
  title: string;
}): string {
  const id = product.externalId?.trim() || product.productId?.trim();
  if (id) return `id:${id}`;
  const title = product.title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return `titulo:${title}`;
}

export type StoreLearningSignals = {
  /** Produtos que já venderam pelo link (chave → evidência). */
  soldProducts: Record<string, { orders: number; tag: string }>;
  /** Pedidos registrados por faixa de preço dos produtos das etiquetas. */
  priceBandOrders: Partial<Record<PriceBand, number>>;
  /**
   * Produtos anunciados há 7+ dias com lançamento cobrindo o período e
   * ZERO pedidos na etiqueta — alimenta o `daysWithoutSale` real.
   */
  staleProducts: Record<string, { daysWithoutSale: number; tag: string; clicks: number }>;
  /** Quantos lançamentos sustentam os sinais (0 = sem aprendizado). */
  entriesCount: number;
};

export const EMPTY_LEARNING_SIGNALS: StoreLearningSignals = {
  soldProducts: {},
  priceBandOrders: {},
  staleProducts: {},
  entriesCount: 0,
};

export type LearningTagProducts = {
  tag: string;
  products: Array<{
    externalId?: string;
    productId?: string;
    title: string;
    price: number;
    /** Quando o produto entrou no lote anunciado (data da rodada). */
    announcedAt: string;
  }>;
};

function daysBetween(fromDate: string, toDate: string): number {
  const from = new Date(`${fromDate.slice(0, 10)}T12:00:00Z`).getTime();
  const to = new Date(`${toDate.slice(0, 10)}T12:00:00Z`).getTime();
  return Math.floor((to - from) / 86_400_000);
}

/**
 * Monta os sinais a partir do livro + produtos de cada etiqueta. Pura.
 *
 * - Etiqueta com pedidos > 0: cada produto dela ganha evidência de
 *   venda (o ML agrupa por etiqueta, não por link — a evidência é do
 *   lote, e o motivo no painel diz isso) e a faixa de preço dele soma.
 * - Etiqueta com lançamento cobrindo 7+ dias desde o anúncio e zero
 *   pedidos no total: produto vira "parado" com dias reais.
 * - Etiqueta sem lançamento: nenhum sinal (ausência ≠ zero).
 */
export function buildLearningSignals(
  entries: StoreConversionEntry[],
  tagProducts: LearningTagProducts[]
): StoreLearningSignals {
  const signals: StoreLearningSignals = {
    soldProducts: {},
    priceBandOrders: {},
    staleProducts: {},
    entriesCount: entries.length,
  };
  if (entries.length === 0) return signals;

  const entriesByTag = new Map<string, StoreConversionEntry[]>();
  for (const entry of entries) {
    const group = entriesByTag.get(entry.tag);
    if (group) group.push(entry);
    else entriesByTag.set(entry.tag, [entry]);
  }

  for (const { tag, products } of tagProducts) {
    const tagEntries = entriesByTag.get(tag);
    if (!tagEntries || tagEntries.length === 0) continue;
    const totals = sumConversion(tagEntries);
    const lastPeriodEnd = tagEntries.map((entry) => entry.periodEnd).sort().at(-1) ?? "";

    for (const product of products) {
      const key = storeProductLearningKey(product);
      if (totals.orders > 0) {
        const previous = signals.soldProducts[key];
        if (!previous || totals.orders > previous.orders) {
          signals.soldProducts[key] = { orders: totals.orders, tag };
        }
        const band = priceBand(product.price);
        signals.priceBandOrders[band] =
          (signals.priceBandOrders[band] ?? 0) + totals.orders;
        delete signals.staleProducts[key];
      } else if (!signals.soldProducts[key]) {
        const days = daysBetween(product.announcedAt, lastPeriodEnd);
        if (days >= 7) {
          const previous = signals.staleProducts[key];
          if (!previous || days > previous.daysWithoutSale) {
            signals.staleProducts[key] = {
              daysWithoutSale: days,
              tag,
              clicks: totals.clicks,
            };
          }
        }
      }
    }
  }
  return signals;
}

// ---------------------------------------------------------------------------
// Revisão de mandato com evidência
// ---------------------------------------------------------------------------

export type MandateReviewSuggestion = {
  action: "sem-dados" | "manter" | "subir" | "descer";
  currentCap: number;
  suggestedCap: number;
  reason: string;
};

/**
 * Sugestão de teto a partir da evidência do canal. NUNCA ajusta sozinha:
 * quem decide é o Jadiel (botão na aba Conversão usa a rota de mandato
 * existente). Sem lançamento do canal → "sem-dados", teto intacto.
 */
export function suggestMandateCap(input: {
  channelLabel: string;
  currentCap: number;
  maxCap: number;
  publishedCount: number;
  conversion: ConversionTotals;
}): MandateReviewSuggestion {
  const { channelLabel, currentCap, maxCap, publishedCount, conversion } = input;
  if (conversion.entries === 0) {
    return {
      action: "sem-dados",
      currentCap,
      suggestedCap: currentCap,
      reason: `Sem lançamento de conversão do ${channelLabel} ainda (${publishedCount} publicação(ões) registrada(s)). Lance os números do painel do ML para a revisão ter evidência — teto mantido em ${currentCap}/dia.`,
    };
  }
  if (conversion.orders >= 3 && currentCap < maxCap) {
    return {
      action: "subir",
      currentCap,
      suggestedCap: currentCap + 1,
      reason: `${channelLabel} já converteu: ${conversion.orders} pedido(s) e ${formatBRL(conversion.commissionCents)} de comissão registrados. Vale testar ${currentCap + 1}/dia (hoje ${currentCap}/dia).`,
    };
  }
  if (conversion.clicks >= 50 && conversion.orders === 0 && currentCap > 1) {
    return {
      action: "descer",
      currentCap,
      suggestedCap: currentCap - 1,
      reason: `${channelLabel} teve ${conversion.clicks} clique(s) e nenhum pedido registrado. Reduzir para ${currentCap - 1}/dia (hoje ${currentCap}/dia) enquanto o ranking aprende, ou manter e observar mais uma semana.`,
    };
  }
  return {
    action: "manter",
    currentCap,
    suggestedCap: currentCap,
    reason: `${channelLabel}: ${conversion.clicks} clique(s), ${conversion.orders} pedido(s), ${formatBRL(conversion.commissionCents)} registrados. Evidência ainda curta para mexer — manter ${currentCap}/dia.`,
  };
}
