/**
 * Leitura REAL de páginas web com navegação rasa (links do mesmo host),
 * guard SSRF completo, teto de bytes e deadline. O conteúdo lido é DADO NÃO
 * CONFIÁVEL: devolvido como texto sanitizado, nunca executado nem tratado
 * como instrução do sistema.
 */

import { isSafeResearchUrl } from "./research";
import { stripTags } from "./webSearch";

export const PAGE_MAX_BYTES = 120_000;
export const PAGE_TIMEOUT_MS = 15_000;

export type ReadPageResult =
  | {
      ok: true;
      url: string;
      title: string;
      text: string;
      /** Links do mesmo host para aprofundar (já validados pelo guard). */
      links: string[];
      bytes: number;
      fetchedAt: string;
    }
  | { ok: false; url: string; error: string };

/** Extrai título + texto visível + links do mesmo host do HTML. */
export function extractPageContent(html: string, baseUrl: string): { title: string; text: string; links: string[] } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = stripTags(titleMatch?.[1] ?? "").slice(0, 200);
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  const text = stripTags(body).slice(0, PAGE_MAX_BYTES);
  const links: string[] = [];
  try {
    const base = new URL(baseUrl);
    for (const m of body.matchAll(/href="([^"#]+)"/g)) {
      try {
        const resolved = new URL(m[1], base);
        if (resolved.hostname !== base.hostname) continue;
        if (!isSafeResearchUrl(resolved.toString())) continue;
        resolved.hash = "";
        const href = resolved.toString();
        if (href !== base.toString()) links.push(href);
        if (links.length >= 20) break;
      } catch {
        continue;
      }
    }
  } catch {
    // baseUrl inválido — sem links
  }
  return { title, text, links: [...new Set(links)] };
}

/** Lê uma página de verdade. `null` de rede/fetch é FALHA, nunca sucesso vazio. */
export async function readPage(opts: {
  url: string;
  fetch?: (url: string) => Promise<string | null>;
  now?: () => Date;
}): Promise<ReadPageResult> {
  const url = isSafeResearchUrl(opts.url);
  if (!url) return { ok: false, url: opts.url, error: "URL recusada pelo guard de segurança" };
  const fetchDoc = opts.fetch ?? defaultPageFetch;
  let html: string | null = null;
  try {
    html = await fetchDoc(url.toString());
  } catch (err) {
    return { ok: false, url: url.toString(), error: err instanceof Error ? err.message : String(err) };
  }
  if (html === null || html.trim().length === 0) {
    return { ok: false, url: url.toString(), error: "conteúdo não acessível (vazio ou fetch falhou)" };
  }
  const { title, text, links } = extractPageContent(html, url.toString());
  return {
    ok: true,
    url: url.toString(),
    title,
    text,
    links,
    bytes: html.length,
    fetchedAt: (opts.now ?? (() => new Date()))().toISOString(),
  };
}

/**
 * Sessão de navegação: lê a página inicial e aprofunda até `maxPages`
 * links do mesmo host (busca real de detalhe, não só snippet).
 */
export async function readPageWithDepth(opts: {
  url: string;
  maxPages?: number;
  fetch?: (url: string) => Promise<string | null>;
  now?: () => Date;
}): Promise<{ pages: Extract<ReadPageResult, { ok: true }>[]; failures: ReadPageResult[] }> {
  const maxPages = Math.max(1, Math.min(8, opts.maxPages ?? 3));
  const pages: Extract<ReadPageResult, { ok: true }>[] = [];
  const failures: ReadPageResult[] = [];
  const visited = new Set<string>();

  const first = await readPage({ url: opts.url, fetch: opts.fetch, now: opts.now });
  if (!first.ok) return { pages, failures: [first] };
  pages.push(first);
  visited.add(first.url);

  const queue: string[] = [...first.links];
  while (queue.length > 0 && pages.length < maxPages) {
    const link = queue.shift();
    if (!link || visited.has(link)) continue;
    visited.add(link);
    const deep = await readPage({ url: link, fetch: opts.fetch, now: opts.now });
    if (deep.ok) {
      pages.push(deep);
      for (const next of deep.links) {
        if (!visited.has(next) && !queue.includes(next) && pages.length + queue.length < maxPages * 4) {
          queue.push(next);
        }
      }
    } else {
      failures.push(deep);
    }
  }
  return { pages, failures };
}

async function defaultPageFetch(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; PlutaoOS-Research/1.0)",
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.slice(0, PAGE_MAX_BYTES * 4);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
