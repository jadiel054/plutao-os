/**
 * Coleta do Bot Loja via scraper omkarcloud/mercado-libre-scraper (sidecar).
 *
 * Por que um sidecar (e não o navegador): o spike da run #13 (branch
 * feat/spike-ml-scraper, 2026-12-10) provou que o mecanismo do scraper —
 * curl_cffi com impersonação TLS de Chrome + user-agent do webview do app
 * Android do ML + `?skipWebview=true` — devolve dados a partir do runner
 * do GitHub (HTTP 200, 638 produtos, 50 na página, todos com preço),
 * enquanto a coleta por navegador (Playwright, mesmo com o fingerprint
 * endurecido da PR #243) continua caindo na parede
 * `/gz/account-verification` e a API pública do ML segue 403.
 *
 * Como funciona nesta fatia:
 *   - O workflow `browser-worker.yml` sobe o scraper como processo ao lado
 *     do `next start` (clone com commit fixado, pip install, API em
 *     http://127.0.0.1:8000) ANTES da rodada do Bot Loja.
 *   - O app chama `GET <base>/products/search?site=MLB&query=<termo>` e
 *     mapeia `results[]` para `StoreListing` (título, preço, vendidos,
 *     avaliação, link). Sem segredo, sem login, sem tocar na conta.
 *   - Se o sidecar estiver fora do ar, devolver erro ou vir vazio, a rota
 *     cai para a coleta por navegador atual (fallback; a rodada nunca
 *     falha por causa do scraper — o diagnóstico registra a tentativa).
 *
 * O que NÃO faz: não roda o scraper inteiro (só a busca), não cria
 * anúncio, não vende, não usa a sessão logada. Próxima fatia documentada
 * (não nesta): portar o mecanismo para TypeScript (fetch com o UA do
 * webview + skipWebview + parse de `_n.ctx.r`) para dispensar o sidecar
 * Python — só depois que esta fatia provar `collected > 0` ao vivo, para
 * haver uma base de comparação.
 */

import type { StoreListing } from "./storeRun";

/** Site do Mercado Livre usado pela coleta (Brasil). */
export const ML_SCRAPER_SITE = "MLB";

/** Nome da variável de ambiente com a URL base do sidecar do scraper. */
export const ML_SCRAPER_URL_ENV = "PLUTAO_ML_SCRAPER_URL";

/** Commit do scraper fixado no workflow (o mesmo do spike, run #13). */
export const ML_SCRAPER_PINNED_COMMIT = "13580c8ae767b46340fa318cffd3afc7142cc9ea";

/** Máximo de listings por nicho (mesmo teto da coleta por navegador). */
export const ML_SCRAPER_MAX_LISTINGS_PER_NICHE = 20;

/** Timeout de uma busca no sidecar (o fetch interno do scraper é 40s). */
export const ML_SCRAPER_SEARCH_TIMEOUT_MS = 120_000;

/** Erro de transporte/HTTP/resposta do sidecar do scraper. */
export class MlScraperError extends Error {
  constructor(
    message: string,
    readonly httpStatus?: number
  ) {
    super(message);
    this.name = "MlScraperError";
  }
}

/**
 * URL base do sidecar a partir do ambiente. Devolve undefined quando a
 * variável está ausente ou em branco — nesse caso a coleta usa só o
 * navegador (comportamento anterior a esta fatia).
 */
export function getMlScraperBaseUrl(env?: { PLUTAO_ML_SCRAPER_URL?: string }): string | undefined {
  const raw = (env?.PLUTAO_ML_SCRAPER_URL ?? process.env.PLUTAO_ML_SCRAPER_URL)?.trim();
  return raw ? raw.replace(/\/+$/, "") : undefined;
}

/**
 * URL da busca no sidecar. Função pura: a query é o termo de busca do
 * nicho (ex.: "Casa Útil barato"), codificada como query param.
 */
export function buildMlScraperSearchUrl(baseUrl: string, query: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/products/search?site=${ML_SCRAPER_SITE}&query=${encodeURIComponent(query)}`;
}

type ScraperPrice = {
  current?: { amount?: unknown; currency?: unknown } | null;
  previous?: { amount?: unknown; currency?: unknown } | null;
  discount_percent?: unknown;
  installments?: {
    quantity?: unknown;
    amount?: { amount?: unknown; currency?: unknown } | null;
    is_interest_free?: unknown;
  } | null;
};

type ScraperResult = {
  id?: unknown;
  product_id?: unknown;
  title?: unknown;
  link?: unknown;
  image?: unknown;
  seller?: { name?: unknown; is_official_store?: unknown } | null;
  price?: ScraperPrice | null;
  rating?: unknown;
  sold_quantity?: unknown;
};

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Um item de `results[]` do scraper -> `StoreListing`, ou undefined quando
 * não tem título ou preço válido (não inventa listing). Função pura.
 * Formato confirmado no artefato da run #13 (`spike-search.json`):
 * `price.current.amount` (número), `sold_quantity` (número|null),
 * `rating` (número|null), `link` (URL do produto).
 *
 * F1 do executor: também mapeia a matéria-prima de execução que já vinha
 * no resultado e era descartada — `id`, `product_id`, `image` (50/50 na
 * run #13), `seller` (pode ser null), `price.previous`,
 * `price.discount_percent` e `price.installments`. Tudo opcional e
 * defensivo: campo ausente/inválido simplesmente não entra no listing.
 */
export function mapMlScraperResult(result: unknown): StoreListing | undefined {
  if (!result || typeof result !== "object") return undefined;
  const item = result as ScraperResult;
  const title = asNonEmptyString(item.title);
  const price = asFiniteNumber(item.price?.current?.amount);
  if (!title || price === undefined || price <= 0) return undefined;
  const listing: StoreListing = {
    title: title.slice(0, 120),
    price,
    source: "mercado-livre",
  };
  const sold = asFiniteNumber(item.sold_quantity);
  if (sold !== undefined) listing.sold = sold;
  const rating = asFiniteNumber(item.rating);
  if (rating !== undefined) listing.rating = rating;
  const url = asNonEmptyString(item.link);
  if (url) listing.url = url;
  const externalId = asNonEmptyString(item.id);
  if (externalId) listing.externalId = externalId;
  const productId = asNonEmptyString(item.product_id);
  if (productId) listing.productId = productId;
  const image = asNonEmptyString(item.image);
  if (image && isHttpsUrl(image)) listing.imageUrl = image;
  const sellerName = asNonEmptyString(item.seller?.name);
  if (sellerName) listing.sellerName = sellerName.slice(0, 120);
  if (item.seller?.is_official_store === true) listing.sellerOfficialStore = true;
  const previousPrice = asFiniteNumber(item.price?.previous?.amount);
  if (previousPrice !== undefined && previousPrice > price) {
    listing.previousPrice = previousPrice;
  }
  const discountPercent = asFiniteNumber(item.price?.discount_percent);
  if (discountPercent !== undefined && discountPercent > 0 && discountPercent < 100) {
    listing.discountPercent = Math.round(discountPercent);
  }
  const installments = item.price?.installments;
  const installmentCount = asFiniteNumber(installments?.quantity);
  const installmentAmount = asFiniteNumber(installments?.amount?.amount);
  if (
    installmentCount !== undefined &&
    installmentCount >= 2 &&
    installmentAmount !== undefined &&
    installmentAmount > 0
  ) {
    listing.installments = {
      count: Math.floor(installmentCount),
      amount: installmentAmount,
      ...(installments?.is_interest_free === true ? { interestFree: true } : {}),
    };
  }
  return listing;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Resposta da busca do scraper -> listings (+ total informado pelo
 * servidor). Função pura e tolerante: resposta sem `results` vira lista
 * vazia com total 0; itens inválidos são descartados, não quebram o resto.
 */
export function parseMlScraperSearchResponse(data: unknown): {
  listings: StoreListing[];
  totalCount: number;
} {
  if (!data || typeof data !== "object") return { listings: [], totalCount: 0 };
  const payload = data as { results?: unknown; count?: unknown };
  const totalCount = asFiniteNumber(payload.count) ?? 0;
  const raw = Array.isArray(payload.results) ? payload.results : [];
  const listings: StoreListing[] = [];
  for (const item of raw) {
    if (listings.length >= ML_SCRAPER_MAX_LISTINGS_PER_NICHE) break;
    const listing = mapMlScraperResult(item);
    if (listing) listings.push(listing);
  }
  return { listings, totalCount };
}

export type MlScraperSearchOutcome = {
  listings: StoreListing[];
  totalCount: number;
  httpStatus: number;
};

type FetchFn = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/**
 * Uma busca no sidecar do scraper. Lança `MlScraperError` em HTTP != 200,
 * JSON inválido ou timeout — quem chama decide o fallback (navegador).
 * O `fetchFn` é injetável para testes; por padrão usa o `fetch` global.
 */
export async function fetchMlScraperListings(
  baseUrl: string,
  query: string,
  opts?: { fetchFn?: FetchFn; timeoutMs?: number }
): Promise<MlScraperSearchOutcome> {
  const url = buildMlScraperSearchUrl(baseUrl, query);
  const timeoutMs = opts?.timeoutMs ?? ML_SCRAPER_SEARCH_TIMEOUT_MS;
  const doFetch: FetchFn = opts?.fetchFn ?? ((u, init) => fetch(u, init));
  let res: { ok: boolean; status: number; json: () => Promise<unknown> };
  try {
    res = await doFetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "SCRAPER_FETCH_FAILED";
    throw new MlScraperError(`SCRAPER_UNREACHABLE: ${reason}`);
  }
  if (!res.ok) {
    throw new MlScraperError(`SCRAPER_HTTP_${res.status}`, res.status);
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new MlScraperError("SCRAPER_INVALID_JSON", res.status);
  }
  const { listings, totalCount } = parseMlScraperSearchResponse(data);
  return { listings, totalCount, httpStatus: res.status };
}
