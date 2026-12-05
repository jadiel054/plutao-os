/**
 * Fetch de pesquisa com defesa SSRF COMPLETA na cadeia de requisição:
 *   - cada destino de redirecionamento é revalidado (redirect: "manual");
 *   - DNS é resolvido ANTES do fetch e TODOS os endereços (IPv4 e IPv6) são
 *     validados contra faixas privadas/reservadas — mitiga DNS rebinding
 *     (janela TOCTOU residual declarada como limitação honesta);
 *   - limite de redirecionamentos e timeout POR operação;
 *   - limite de bytes aplicado DURANTE a leitura (stream cancelado ao atingir
 *     o teto — não apenas cortar o texto depois de baixar tudo);
 *   - falha nunca vira conteúdo inventado.
 */

import { isSafeResearchUrl } from "./research";

export const PAGE_MAX_BYTES = 120_000;
export const PAGE_TIMEOUT_MS = 15_000;
export const MAX_REDIRECTS = 3;

type LookupAddress = { address: string; family: number };

export type SafeFetchResult =
  | { ok: true; url: string; finalUrl: string; text: string; bytes: number; redirects: number }
  | { ok: false; url: string; error: string; code: "SSRF_BLOCKED" | "DNS_BLOCKED" | "DNS_FAILED" | "REDIRECT_LIMIT" | "HTTP_ERROR" | "NETWORK" | "EMPTY" };

/** Faixas IPv4/IPv6 privadas, reservadas, link-local e de loopback. */
export function isPrivateAddress(address: string): boolean {
  const a = address.toLowerCase();
  if (a.includes(":")) {
    if (a === "::1" || a === "::") return true;
    if (a.startsWith("fe8") || a.startsWith("fe9") || a.startsWith("fea") || a.startsWith("feb")) return true; // fe80::/10 link-local
    if (a.startsWith("fc") || a.startsWith("fd")) return true; // fc00::/7 unique local
    if (a.startsWith("::ffff:")) return isPrivateAddress(a.slice("::ffff:".length)); // IPv4-mapped
    if (a.startsWith("64:ff9b:")) return true; // NAT64
    if (a.startsWith("2002:")) return true; // 6to4 — pode encapsular v4 privado
    if (a.startsWith("::ffff:0:")) return true;
    return false;
  }
  const parts = a.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return true;
  const [o1, o2] = parts;
  if (o1 === 0 || o1 === 10 || o1 === 127) return true; // this-network, privado, loopback
  if (o1 === 169 && o2 === 254) return true; // link-local (inclui metadata AWS)
  if (o1 === 172 && o2 >= 16 && o2 <= 31) return true;
  if (o1 === 192 && o2 === 168) return true;
  if (o1 === 100 && o2 >= 64 && o2 <= 127) return true; // CGNAT
  if (o1 === 192 && o2 === 0) return true; // 192.0.0.0/24 + 192.0.2.0/24 (doc)
  if (o1 === 198 && (o2 === 18 || o2 === 19)) return true; // benchmark
  if (o1 === 198 && o2 === 51) return true;
  if (o1 === 203 && o2 === 0) return true; // doc
  if (o1 >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/** Resolve o host e valida TODOS os endereços retornados (v4 e v6). */
export async function assertPublicDns(
  hostname: string,
  lookup?: (hostname: string) => Promise<LookupAddress[]>
): Promise<true | { error: string; code: "DNS_BLOCKED" | "DNS_FAILED" }> {
  try {
    const addresses = lookup
      ? await lookup(hostname)
      : await dnsLookupAll(hostname);
    if (!addresses || addresses.length === 0) {
      return { error: `DNS não retornou endereços para ${hostname}`, code: "DNS_FAILED" };
    }
    const blocked = addresses.filter((a) => isPrivateAddress(a.address));
    if (blocked.length > 0) {
      return { error: `host ${hostname} resolve para endereço não público — bloqueado`, code: "DNS_BLOCKED" };
    }
    return true;
  } catch (err) {
    return { error: `falha de DNS para ${hostname}: ${err instanceof Error ? err.message : String(err)}`, code: "DNS_FAILED" };
  }
}

async function dnsLookupAll(hostname: string): Promise<LookupAddress[]> {
  const dns = await import("node:dns");
  const promises = dns.promises ?? (dns as unknown as { promises: typeof dns.promises }).promises;
  const result = await promises.lookup(hostname, { all: true, verbatim: true });
  return result.map((r) => ({ address: r.address, family: r.family }));
}

/** Lê o body em streaming com teto de bytes DURANTE a transferência. */
async function readBodyWithLimit(
  res: Response,
  maxBytes: number
): Promise<{ text: string; bytes: number; truncated: boolean } | { error: string }> {
  const body = res.body;
  if (!body) {
    const text = await res.text();
    return { text: text.slice(0, maxBytes), bytes: Math.min(text.length, maxBytes), truncated: text.length > maxBytes };
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        text += decoder.decode(value.subarray(0, Math.max(0, value.byteLength - (received - maxBytes))), { stream: true });
        void reader.cancel().catch(() => undefined);
        return { text, bytes: maxBytes, truncated: true };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { text, bytes: received, truncated: false };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Fetch de pesquisa seguro. `fetchImpl` e `lookup` injetáveis para testes
 * determinísticos. Produção: fetch global + DNS do sistema.
 */
export async function safeFetchText(rawUrl: string, opts: {
  fetchImpl?: typeof fetch;
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
} = {}): Promise<SafeFetchResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? PAGE_MAX_BYTES;
  const timeoutMs = opts.timeoutMs ?? PAGE_TIMEOUT_MS;
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;

  let currentUrl = isSafeResearchUrl(rawUrl);
  if (!currentUrl) {
    return { ok: false, url: rawUrl, error: "URL recusada pelo guard de segurança", code: "SSRF_BLOCKED" };
  }
  let redirects = 0;

  for (;;) {
    const dnsCheck = await assertPublicDns(currentUrl.hostname, opts.lookup);
    if (dnsCheck !== true) {
      return { ok: false, url: rawUrl, error: dnsCheck.error, code: dnsCheck.code };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(currentUrl.toString(), {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; PlutaoOS-Research/1.0)",
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9",
        },
      });
    } catch (err) {
      return { ok: false, url: rawUrl, error: err instanceof Error ? err.message : String(err), code: "NETWORK" };
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        return { ok: false, url: rawUrl, error: `redirecionamento ${res.status} sem Location`, code: "HTTP_ERROR" };
      }
      if (redirects >= maxRedirects) {
        return { ok: false, url: rawUrl, error: `limite de ${maxRedirects} redirecionamentos excedido`, code: "REDIRECT_LIMIT" };
      }
      const next: URL | null = isSafeResearchUrl(new URL(location, currentUrl).toString());
      if (!next) {
        return { ok: false, url: rawUrl, error: `destino de redirecionamento recusado pelo guard SSRF: ${location}`, code: "SSRF_BLOCKED" };
      }
      const nextDns = await assertPublicDns(next.hostname, opts.lookup);
      if (nextDns !== true) {
        return { ok: false, url: rawUrl, error: nextDns.error, code: nextDns.code };
      }
      currentUrl = next;
      redirects++;
      continue;
    }

    if (!res.ok) {
      return { ok: false, url: rawUrl, error: `HTTP ${res.status}`, code: "HTTP_ERROR" };
    }

    const body = await readBodyWithLimit(res, maxBytes);
    if ("error" in body) {
      return { ok: false, url: rawUrl, error: body.error, code: "NETWORK" };
    }
    if (body.text.trim().length === 0) {
      return { ok: false, url: rawUrl, error: "conteúdo vazio", code: "EMPTY" };
    }
    return {
      ok: true,
      url: isSafeResearchUrl(rawUrl)?.toString() ?? rawUrl,
      finalUrl: currentUrl.toString(),
      text: body.text,
      bytes: body.bytes,
      redirects,
    };
  }
}
