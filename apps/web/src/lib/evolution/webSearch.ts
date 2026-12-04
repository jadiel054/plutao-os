/**
 * Busca REAL na web, sem chave de API: DuckDuckGo HTML endpoint parseado.
 * Resultados são DADOS NÃO CONFIÁVEIS: só se tornam evidência depois que a
 * página é efetivamente lida (pageReader). Guard SSRF completo (reuso do
 * validateBrowserUrl + bloqueio de IPs privados/link-local do módulo research).
 * Fetcher injetável — testes determinísticos sem rede.
 */

import { isSafeResearchUrl } from "./research";

export type WebSearchResult = {
  title: string;
  url: string;
  snippet: string;
};

export type WebSearchOutcome =
  | { ok: true; results: WebSearchResult[]; engine: string }
  | { ok: false; error: string };

const SEARCH_TIMEOUT_MS = 12_000;
const MAX_RESULTS = 8;

/** Extração tolerante dos resultados do DuckDuckGo HTML (classes estáveis). */
export function parseDuckDuckGoHtml(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const linkRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetRe = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  const snippets: string[] = [];
  for (const m of html.matchAll(snippetRe)) snippets.push(stripTags(m[1] ?? ""));
  let i = 0;
  for (const m of html.matchAll(linkRe)) {
    const rawHref = m[1] ?? "";
    const title = stripTags(m[2] ?? "").trim();
    if (!title) continue;
    // DDG envolve URLs em redirect /l/?uddg=<encoded>
    const url = decodeDdgHref(rawHref);
    if (!url) continue;
    results.push({ title, url, snippet: (snippets[i] ?? "").slice(0, 300) });
    i++;
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

export function decodeDdgHref(raw: string): string | null {
  try {
    if (raw.startsWith("//duckduckgo.com/l/") || raw.includes("/l/?uddg=")) {
      const uddg = new URL(raw.startsWith("//") ? `https:${raw}` : raw, "https://duckduckgo.com");
      const target = uddg.searchParams.get("uddg");
      if (target) {
        const decoded = decodeURIComponent(target);
        return isSafeResearchUrl(decoded)?.toString() ?? null;
      }
      return null;
    }
    if (raw.startsWith("//")) raw = `https:${raw}`;
    return isSafeResearchUrl(raw)?.toString() ?? null;
  } catch {
    return null;
  }
}

export function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Executa a busca. Falha honesta quando o mecanismo não responde. */
export async function runWebSearch(opts: {
  query: string;
  fetch?: (url: string) => Promise<string | null>;
  maxResults?: number;
}): Promise<WebSearchOutcome> {
  const query = String(opts.query ?? "").trim();
  if (!query) return { ok: false, error: "consulta vazia" };
  const fetchDoc = opts.fetch ?? defaultFetch;
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query).slice(0, 400)}`;
  try {
    const html = await fetchDoc(url);
    if (html === null) {
      return { ok: false, error: "mecanismo de busca indisponível (fetch falhou)" };
    }
    const results = parseDuckDuckGoHtml(html).slice(0, opts.maxResults ?? MAX_RESULTS);
    if (results.length === 0) {
      return { ok: false, error: "nenhum resultado interpretável do mecanismo de busca" };
    }
    return { ok: true, results, engine: "duckduckgo-html" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function defaultFetch(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; PlutaoOS-Research/1.0)",
        Accept: "text/html",
      },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
