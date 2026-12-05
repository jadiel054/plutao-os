import { describe, expect, it } from "vitest";
import { isPrivateAddress, safeFetchText } from "../safeFetch";

type LookupAddress = { address: string; family: number };

const PUBLIC_DNS: Record<string, LookupAddress[]> = {
  "docs.example.com": [{ address: "93.184.216.34", family: 4 }],
  "redirect.example.com": [{ address: "93.184.216.35", family: 4 }],
  "evil.example.com": [{ address: "10.0.0.5", family: 4 }],
};

function fakeLookup() {
  return async (hostname: string) => {
    const hit = PUBLIC_DNS[hostname];
    if (!hit) throw new Error(`NXDOMAIN ${hostname}`);
    return hit;
  };
}

function htmlResponse(body: string, status = 200, headers: Record<string, string> = {}) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}

function streamResponse(chunks: Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/html" } });
}

describe("safeFetch — navegação com guard SSRF completo", () => {
  it("redirecionamento SEGURO é seguido e validado em cada destino (finalUrl real)", async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string | URL | Request): Promise<Response> => {
      calls.push(String(url));
      if (calls.length === 1) {
        return htmlResponse("", 301, { location: "https://docs.example.com/real-page" });
      }
      return htmlResponse("<html>conteúdo real da página</html>");
    };
    const res = await safeFetchText("https://redirect.example.com/start", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.redirects).toBe(1);
    expect(res.finalUrl).toBe("https://docs.example.com/real-page");
    expect(res.text).toContain("conteúdo real");
    expect(calls).toHaveLength(2);
  });

  it("redirecionamento para IP PRIVADO/rede interna é BLOQUEADO (SSRF_BLOCKED)", async () => {
    const fetchImpl = async (): Promise<Response> =>
      htmlResponse("", 302, { location: "http://169.254.169.254/latest/meta-data/" });
    const res = await safeFetchText("https://redirect.example.com/start", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("SSRF_BLOCKED");
  });

  it("DNS que resolve para endereço PRIVADO é bloqueado (anti DNS rebinding)", async () => {
    const fetchImpl = async (): Promise<Response> => htmlResponse("<html>nunca</html>");
    const res = await safeFetchText("https://evil.example.com/page", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("DNS_BLOCKED");
  });

  it("limite de REDIRECIONAMENTOS é respeitado (REDIRECT_LIMIT)", async () => {
    const fetchImpl = async (): Promise<Response> =>
      htmlResponse("", 302, { location: "https://docs.example.com/next" });
    const res = await safeFetchText("https://redirect.example.com/start", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
      maxRedirects: 2,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("REDIRECT_LIMIT");
  });

  it("limite de BYTES é aplicado DURANTE a leitura (stream cortado no teto)", async () => {
    const total = 5_000;
    const payload = new TextEncoder().encode("x".repeat(total));
    const fetchImpl = async (): Promise<Response> => streamResponse([payload]);
    const res = await safeFetchText("https://docs.example.com/big", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
      maxBytes: 1_000,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.bytes).toBe(1_000);
    expect(res.text.length).toBeLessThanOrEqual(1_000);
  });

  it("erro HTTP e rede NUNCA viram conteúdo (falha honesta)", async () => {
    const httpFail = await safeFetchText("https://docs.example.com/404", {
      fetchImpl: (async () => htmlResponse("not found", 404)) as typeof fetch,
      lookup: fakeLookup(),
    });
    expect(httpFail.ok).toBe(false);
    if (!httpFail.ok) expect(httpFail.code).toBe("HTTP_ERROR");

    const netFail = await safeFetchText("https://docs.example.com/net", {
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch,
      lookup: fakeLookup(),
    });
    expect(netFail.ok).toBe(false);
    if (!netFail.ok) expect(netFail.code).toBe("NETWORK");
  });
});

describe("isPrivateAddress — faixas IPv4 e IPv6 protegidas", () => {
  it("bloqueia loopback, privadas, link-local, CGNAT, multicast e IPv6 local", () => {
    for (const addr of [
      "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
      "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
      "::1", "::", "fe80::1", "fc00::1", "fd12::1", "::ffff:10.0.0.1", "64:ff9b::1.2.3.4",
    ]) {
      expect(isPrivateAddress(addr)).toBe(true);
    }
  });

  it("endereços públicos legítimos passam", () => {
    for (const addr of ["93.184.216.34", "8.8.8.8", "2606:4700::6810:85e5"]) {
      expect(isPrivateAddress(addr)).toBe(false);
    }
  });
});
