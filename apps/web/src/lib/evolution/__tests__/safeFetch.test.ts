import { afterEach, describe, expect, it } from "vitest";
import {
  createValidatingLookup,
  isPrivateAddress,
  safeFetchText,
} from "../safeFetch";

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

function stuckStreamResponse(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start() {
      // nunca enfileira nem fecha — corpo "travado" após os cabeçalhos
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

  it("DNS que MUDA entre consultas é revalidado em cada redirect (rebinding pós-hop bloqueado)", async () => {
    let calls = 0;
    const fetchImpl = async (): Promise<Response> =>
      htmlResponse("", 302, { location: "https://mut.example.com/next" });
    const res = await safeFetchText("https://mut.example.com/start", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: async (hostname) => {
        calls++;
        if (calls === 1) return [{ address: "93.184.216.34", family: 4 }];
        return [{ address: "10.9.9.9", family: 4 }];
      },
    });
    expect(calls).toBeGreaterThanOrEqual(2);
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

  it("TIMEOUT TOTAL cobre a LEITURA DO CORPO: headers chegaram, corpo travado → TIMEOUT", async () => {
    const fetchImpl = async (): Promise<Response> => stuckStreamResponse();
    const res = await safeFetchText("https://docs.example.com/stuck", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
      timeoutMs: 120,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("TIMEOUT");
  });

  it("sem res.body: content-length acima do teto é RECUSADO sem leitura", async () => {
    const noBodyRes = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": "999999" }),
      body: null,
      text: async () => {
        throw new Error("NÃO DEVERIA LER");
      },
    } as unknown as Response;
    const fetchImpl = async (): Promise<Response> => noBodyRes;
    const res = await safeFetchText("https://docs.example.com/huge", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
      maxBytes: 1_000,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("NETWORK");
    expect(res.error).toContain("recusada");
  });

  it("sem res.body: leitura acontece sob o timeout total e é cortada no teto", async () => {
    const noBodyRes = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-length": "800" }),
      body: null,
      text: async () => "y".repeat(5000),
    } as unknown as Response;
    const fetchImpl = async (): Promise<Response> => noBodyRes;
    const res = await safeFetchText("https://docs.example.com/nostream", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
      maxBytes: 1_000,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.bytes).toBe(1_000);
  });

  it("sem res.body: texto que nunca chega é abortado pelo timeout total", async () => {
    const noBodyRes = {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: null,
      text: () => new Promise<string>(() => undefined),
    } as unknown as Response;
    const fetchImpl = async (): Promise<Response> => noBodyRes;
    const res = await safeFetchText("https://docs.example.com/nostream-stuck", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
      timeoutMs: 120,
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("TIMEOUT");
  });

  it("corpo de resposta 3xx é CANCELADO (não consumido)", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("should-not-be-read"));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl = async (): Promise<Response> =>
      new Response(stream, { status: 301, headers: { location: "https://docs.example.com/real" } });
    await safeFetchText("https://redirect.example.com/start", {
      fetchImpl: fetchImpl as typeof fetch,
      lookup: fakeLookup(),
      maxRedirects: 0,
    });
    expect(cancelled).toBe(true);
  });

  it("kill-switch PLUTAO_RESEARCH_DISABLE_EXTERNAL_FETCH desabilita a leitura externa", async () => {
    const previous = process.env.PLUTAO_RESEARCH_DISABLE_EXTERNAL_FETCH;
    process.env.PLUTAO_RESEARCH_DISABLE_EXTERNAL_FETCH = "1";
    try {
      const res = await safeFetchText("https://docs.example.com/page");
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("DISABLED");
    } finally {
      if (previous === undefined) delete process.env.PLUTAO_RESEARCH_DISABLE_EXTERNAL_FETCH;
      else process.env.PLUTAO_RESEARCH_DISABLE_EXTERNAL_FETCH = previous;
    }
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

describe("createValidatingLookup — conexão usa SOMENTE endereço validado", () => {
  it("entrega à conexão apenas endereços unicast globais (IP privado filtrado)", () => {
    const lookup = createValidatingLookup(async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.5", family: 4 },
      { address: "2606:4700::6810:85e5", family: 6 },
    ]);
    return new Promise<void>((resolve, reject) => {
      lookup("mixed.example.com", { all: true }, (err, addresses) => {
        try {
          expect(err).toBeNull();
          expect(addresses).toEqual([{ address: "8.8.8.8", family: 4 }, { address: "2606:4700::6810:85e5", family: 6 }]);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });

  it("TODOS os endereços privados → conexão é recusada com erro", () => {
    const lookup = createValidatingLookup(async () => [
      { address: "169.254.169.254", family: 4 },
      { address: "::ffff:127.0.0.1", family: 6 },
    ]);
    return new Promise<void>((resolve, reject) => {
      lookup("rebind.example.com", {}, (err) => {
        try {
          expect(err).toBeInstanceOf(Error);
          expect((err as Error).message).toContain("recusada");
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });

  it("falha de DNS chega ao callback como erro (nunca endereço)", () => {
    const lookup = createValidatingLookup(async () => {
      throw new Error("SERVFAIL");
    });
    return new Promise<void>((resolve, reject) => {
      lookup("broken.example.com", {}, (err, address) => {
        try {
          expect(err).toBeInstanceOf(Error);
          expect(address ?? "").not.toBe("8.8.8.8");
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });

  it("options.all=true devolve o ARRAY de endereços validados", () => {
    const lookup = createValidatingLookup(async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.5", family: 4 },
      { address: "2606:4700::6810:85e5", family: 6 },
    ]);
    return new Promise<void>((resolve, reject) => {
      lookup("all.example.com", { all: true }, (err, addresses) => {
        try {
          expect(err).toBeNull();
          expect(Array.isArray(addresses)).toBe(true);
          expect(addresses).toEqual([
            { address: "8.8.8.8", family: 4 },
            { address: "2606:4700::6810:85e5", family: 6 },
          ]);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });

  it("options.all=false devolve UM endereço (string) com a family", () => {
    const lookup = createValidatingLookup(async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "2606:4700::6810:85e5", family: 6 },
    ]);
    return new Promise<void>((resolve, reject) => {
      lookup("single.example.com", { all: false }, (err, address, family) => {
        try {
          expect(err).toBeNull();
          expect(address).toBe("8.8.8.8");
          expect(family).toBe(4);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });

  it("options.all=false com todos privados recusa a conexão", () => {
    const lookup = createValidatingLookup(async () => [{ address: "127.0.0.1", family: 4 }]);
    return new Promise<void>((resolve, reject) => {
      lookup("loopback.example.com", { all: false }, (err) => {
        try {
          expect(err).toBeInstanceOf(Error);
          expect((err as Error).message).toContain("recusada");
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });
});

describe("isPrivateAddress — classificador ipaddr.js, SOMENTE unicast global", () => {
  it("bloqueia os 10 endereços obrigatórios da revisão", () => {
    for (const addr of [
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "ff02::1",
      "2001:db8::1",
      "2001::1",
      "100::1",
      "fec0::1",
      "::ffff:127.0.0.1",
      "169.254.169.254",
      "100.64.0.1",
    ]) {
      expect(isPrivateAddress(addr)).toBe(true);
    }
  });

  it("bloqueia loopback, privadas, link-local, CGNAT, multicast, NAT64 e 6to4 com v4 embutido privado", () => {
    for (const addr of [
      "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
      "0.0.0.0", "224.0.0.1", "255.255.255.255",
      "::1", "::", "fe80::1", "fc00::1", "fd12::1", "::ffff:10.0.0.1",
      "64:ff9b::1.2.3.4", "64:ff9b::169.254.169.254", "2002:0a00:0001::1",
      "não-é-um-endereço", "300.1.1.1",
    ]) {
      expect(isPrivateAddress(addr)).toBe(true);
    }
  });

  it("endereços públicos legítimos (unicast global) passam", () => {
    for (const addr of ["93.184.216.34", "8.8.8.8", "1.1.1.1", "2606:4700::6810:85e5", "2607:f8b0:4005:80a::200e"]) {
      expect(isPrivateAddress(addr)).toBe(false);
    }
  });
});
