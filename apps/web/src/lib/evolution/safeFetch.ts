/**
 * Fetch de pesquisa com defesa SSRF COMPLETA na cadeia de requisição:
 *   - cada destino de redirecionamento é revalidado (redirect: "manual");
 *   - DNS é resolvido ANTES do fetch e TODOS os endereços (IPv4 e IPv6) são
 *     validados pelo classificador ipaddr.js — somente unicast global passa;
 *   - em produção a CONEXÃO usa um Agent undici com connect.lookup customizado:
 *     os endereços são validados e o endereço validado é entregue diretamente
 *     à conexão (sem segunda resolução), com hostname preservado para TLS/SNI;
 *     cada redirect abre nova conexão e revalida;
 *   - UM ÚNICO timeout total cobre DNS, conexão, redirects, cabeçalhos e a
 *     LEITURA DO CORPO — nunca é cancelado após os cabeçalhos;
 *   - limite de bytes aplicado DURANTE a leitura (stream cancelado ao atingir
 *     o teto); respostas sem corpo em stream são recusadas quando o
 *     content-length excede o teto e lidas sob o mesmo timeout total;
 *   - corpos de respostas 3xx são cancelados;
 *   - kill-switch PLUTAO_RESEARCH_DISABLE_EXTERNAL_FETCH=1 desabilita a
 *     leitura externa; falha nunca vira conteúdo inventado.
 */

import { Agent, fetch as undiciFetch } from "undici";
import ipaddr from "ipaddr.js";
import { isSafeResearchUrl } from "./research";

export const PAGE_MAX_BYTES = 120_000;
export const PAGE_TIMEOUT_MS = 15_000;
export const MAX_REDIRECTS = 3;

type LookupAddress = { address: string; family: number };

export type SafeFetchErrorCode =
  | "SSRF_BLOCKED"
  | "DNS_BLOCKED"
  | "DNS_FAILED"
  | "REDIRECT_LIMIT"
  | "HTTP_ERROR"
  | "NETWORK"
  | "TIMEOUT"
  | "DISABLED"
  | "EMPTY";

export type SafeFetchResult =
  | { ok: true; url: string; finalUrl: string; text: string; bytes: number; redirects: number }
  | { ok: false; url: string; error: string; code: SafeFetchErrorCode };

/**
 * Classificador de IP com ipaddr.js: permite SOMENTE unicast global.
 * IPv4-mapped IPv6 é desmembrado e o IPv4 embutido reclassificado.
 * Entrada não parseável é tratada como bloqueada (fail-closed).
 */
export function isPrivateAddress(address: string): boolean {
  try {
    const parsed = ipaddr.parse(address.trim());
    if (parsed.kind() === "ipv6") {
      const v6 = parsed as ipaddr.IPv6;
      if (v6.range() === "ipv4Mapped") {
        try {
          return v6.toIPv4Address().range() !== "unicast";
        } catch {
          return true;
        }
      }
      const parts = v6.toByteArray();
      if (parts[0] === 0x64 && parts[1] === 0xff && parts[2] === 0x9b && parts[3] === 0x00 && parts[4] === 0x00) {
        const tail = parts.slice(12);
        return isPrivateAddress(tail.map((b) => b.toString(10)).join("."));
      }
      return v6.range() !== "unicast";
    }
    return (parsed as ipaddr.IPv4).range() !== "unicast";
  } catch {
    return true;
  }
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

let validatingAgent: Agent | null = null;

/**
 * Agent undici cujo connect.lookup valida TODOS os endereços e entrega à
 * conexão apenas endereços unicast globais — sem segunda resolução. O
 * hostname original é preservado para TLS/SNI (undici conecta no IP
 * validado e negocia TLS com o hostname da URL). Cada fetch/redirect usa
 * este dispatcher, revalidando em cada salto.
 */
export type ValidatingLookupOptions = { all?: boolean; family?: number | "IPv4" | "IPv6" };

export type ValidatingLookup = (
  hostname: string,
  options: ValidatingLookupOptions,
  callback: (err: Error | null, address: string | LookupAddress[], family?: number) => void
) => void;

/**
 * Lookup validador no formato do undici connect.lookup: resolve, valida TODOS
 * os endereços e entrega à conexão somente os unicast globais — sem segunda
 * resolução. Undici conecta no endereço devolvido preservando o hostname da
 * URL para TLS/SNI. Respeita `options.all` do contrato de lookup do Node:
 * `all: true` devolve o array de endereços validados; `all: false` devolve o
 * primeiro endereço validado com a family correspondente.
 */
export function createValidatingLookup(
  lookup: (hostname: string) => Promise<LookupAddress[]>
): ValidatingLookup {
  return (hostname, options, callback) => {
    lookup(hostname)
      .then((addresses) => {
        const valid = addresses.filter((a) => !isPrivateAddress(a.address));
        if (valid.length === 0) {
          callback(new Error(`host ${hostname} não resolve para endereço público válido — conexão recusada`), "");
          return;
        }
        if (options?.all) {
          callback(null, valid);
          return;
        }
        callback(null, valid[0].address, valid[0].family);
      })
      .catch((err: unknown) =>
        callback(err instanceof Error ? err : new Error(`falha de DNS para ${hostname}`), "")
      );
  };
}

function getValidatingAgent(): Agent {
  if (!validatingAgent) {
    validatingAgent = new Agent({
      connect: { lookup: createValidatingLookup(dnsLookupAll) },
    });
  }
  return validatingAgent;
}

function externalFetchDisabled(): boolean {
  return process.env.PLUTAO_RESEARCH_DISABLE_EXTERNAL_FETCH === "1";
}

const TIMEOUT_SENTINEL = Symbol("total-timeout");

function signalTimeoutPromise(signal: AbortSignal): Promise<typeof TIMEOUT_SENTINEL> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(TIMEOUT_SENTINEL);
      return;
    }
    signal.addEventListener("abort", () => resolve(TIMEOUT_SENTINEL), { once: true });
  });
}

type BodyRead = { text: string; bytes: number; truncated: boolean } | { error: string; timedOut?: boolean };

async function readBodyWithLimit(res: Response, maxBytes: number, signal: AbortSignal): Promise<BodyRead> {
  const timeoutP = signalTimeoutPromise(signal);
  const body = res.body;
  if (!body) {
    const lenHeader = res.headers.get("content-length");
    const declared = lenHeader !== null ? Number.parseInt(lenHeader, 10) : Number.NaN;
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { error: `content-length ${declared} excede o limite de ${maxBytes} bytes — leitura recusada` };
    }
    const textPromise = res.text();
    textPromise.catch(() => undefined);
    const raced = await Promise.race([textPromise, timeoutP]);
    if (raced === TIMEOUT_SENTINEL) {
      return { error: "timeout total durante a leitura do corpo (sem stream)", timedOut: true };
    }
    const text = raced as string;
    const sliced = text.slice(0, maxBytes);
    return { text: sliced, bytes: sliced.length, truncated: text.length > maxBytes };
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  try {
    for (;;) {
      const readP = reader.read();
      readP.catch(() => undefined);
      const raced = await Promise.race([readP, timeoutP]);
      if (raced === TIMEOUT_SENTINEL) {
        void reader.cancel().catch(() => undefined);
        return { error: "timeout total durante a leitura do corpo", timedOut: true };
      }
      const { done, value } = raced as ReadableStreamReadResult<Uint8Array>;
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
    void reader.cancel().catch(() => undefined);
    if (signal.aborted) return { error: "timeout total durante a leitura do corpo", timedOut: true };
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

type FetchWithDispatcher = (
  url: string,
  init: RequestInit & { dispatcher?: unknown }
) => Promise<Response>;

/**
 * Fetch de pesquisa seguro. `fetchImpl` e `lookup` injetáveis para testes
 * determinísticos. Produção: fetch DO PACOTE undici (mesma instância do
 * Agent — garante que o dispatcher com DNS validado é honrado) + Agent com
 * connect.lookup validador.
 */
export async function safeFetchText(rawUrl: string, opts: {
  fetchImpl?: FetchWithDispatcher;
  lookup?: (hostname: string) => Promise<LookupAddress[]>;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
} = {}): Promise<SafeFetchResult> {
  const injected = opts.fetchImpl !== undefined;
  if (!injected && externalFetchDisabled()) {
    return { ok: false, url: rawUrl, error: "leitura externa desabilitada por PLUTAO_RESEARCH_DISABLE_EXTERNAL_FETCH", code: "DISABLED" };
  }
  const fetchImpl: FetchWithDispatcher = opts.fetchImpl
    ? opts.fetchImpl
    : (url, init) =>
        undiciFetch(url, init as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>;
  const maxBytes = opts.maxBytes ?? PAGE_MAX_BYTES;
  const timeoutMs = opts.timeoutMs ?? PAGE_TIMEOUT_MS;
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;

  let currentUrl = isSafeResearchUrl(rawUrl);
  if (!currentUrl) {
    return { ok: false, url: rawUrl, error: "URL recusada pelo guard de segurança", code: "SSRF_BLOCKED" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let redirects = 0;

    for (;;) {
      const dnsCheck = await assertPublicDns(currentUrl.hostname, opts.lookup);
      if (dnsCheck !== true) {
        return { ok: false, url: rawUrl, error: dnsCheck.error, code: dnsCheck.code };
      }

      const requestInit: RequestInit & { dispatcher?: unknown } = {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; PlutaoOS-Research/1.0)",
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9",
        },
      };
      if (!injected) {
        requestInit.dispatcher = getValidatingAgent();
      }

      let res: Response;
      try {
        res = await fetchImpl(currentUrl.toString(), requestInit);
      } catch (err) {
        if (controller.signal.aborted) {
          return { ok: false, url: rawUrl, error: `timeout total de ${timeoutMs}ms na requisição`, code: "TIMEOUT" };
        }
        return { ok: false, url: rawUrl, error: err instanceof Error ? err.message : String(err), code: "NETWORK" };
      }

      if (res.status >= 300 && res.status < 400) {
        void res.body?.cancel().catch(() => undefined);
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
        void res.body?.cancel().catch(() => undefined);
        return { ok: false, url: rawUrl, error: `HTTP ${res.status}`, code: "HTTP_ERROR" };
      }

      const body = await readBodyWithLimit(res, maxBytes, controller.signal);
      if ("error" in body) {
        return { ok: false, url: rawUrl, error: body.error, code: body.timedOut ? "TIMEOUT" : "NETWORK" };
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
  } finally {
    clearTimeout(timer);
  }
}
