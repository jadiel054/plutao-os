/**
 * Teste de INTEGRAÇÃO REAL (sem mock de fetch): servidor HTTP de verdade em
 * 127.0.0.1, Agent undici de verdade e conexão TCP real via hostname. O
 * resolvedor injetado no connect.lookup simula o DNS apontando o hostname
 * para 127.0.0.1 (o cenário de rebinding); o Agent VALIDADOR deve recusar a
 * conexão, e um Agent SEM validação prova que servidor+resolvedor funcionam
 * — ou seja, a recusa vem da validação SSRF, não de um erro de setup.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import { Agent, fetch as undiciFetch } from "undici";
import { createValidatingLookup } from "../safeFetch";

const HOSTNAME = "loopback.test";

function lookupTo127(): (hostname: string) => Promise<{ address: string; family: number }[]> {
  return async (hostname: string) => {
    if (hostname !== HOSTNAME) throw new Error(`NXDOMAIN ${hostname}`);
    return [{ address: "127.0.0.1", family: 4 }];
  };
}

describe("integração REAL — Agent undici recusa conexão a 127.0.0.1 via hostname", () => {
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("REACHED-LOOPBACK");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("controle: Agent SEM validação conecta (servidor e resolvedor reais funcionam)", async () => {
    const rawAgent = new Agent({
      connect: {
        lookup: (hostname, _options, callback) => {
          lookupTo127()(hostname)
            .then((addrs) => callback(null, addrs))
            .catch((err: unknown) => callback(err instanceof Error ? err : new Error("lookup failed"), ""));
        },
      },
    });
    const res = await undiciFetch(`http://${HOSTNAME}:${port}/`, { dispatcher: rawAgent });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("REACHED-LOOPBACK");
  });

  it("Agent VALIDADOR recusa a conexão ao 127.0.0.1 (SSRF bloqueado na camada de rede)", async () => {
    const validatingAgent = new Agent({
      connect: { lookup: createValidatingLookup(lookupTo127()) },
    });
    let rejection: unknown = null;
    try {
      await undiciFetch(`http://${HOSTNAME}:${port}/`, { dispatcher: validatingAgent });
    } catch (err) {
      rejection = err;
    }
    expect(rejection).toBeInstanceOf(Error);
    const err = rejection as Error & { cause?: Error };
    const combined = `${err.message} ${err.cause?.message ?? ""}`;
    expect(combined).toContain("recusada");
  });
});
