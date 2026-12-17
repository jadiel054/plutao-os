/**
 * Pós-#306: falhas do reteste.
 * 2. Evidência "sem captura" com página viva: a validação da miniatura
 *    exigia sufixo base64 "/9k=", mas o EOI do JPEG (FF D9) só gera
 *    esse sufixo em 1 de 3 alinhamentos — 2/3 das capturas íntegras
 *    eram descartadas.
 * 3. Estado contraditório / "Sessão pronta" após encerrar: durableView
 *    devolvia o snapshot local "ready" mesmo com o registro durável
 *    encerrado em outra instância.
 */
import { describe, expect, it } from "vitest";
import { buildBrowserEvidence } from "../browserEvidence";
import { MemorySessionStore } from "../store";
import { ComputerSessionManager } from "../sessionManager";
import type { ComputerProvider, ComputerSession } from "../provider";

const NOW = 1_700_000_000_000;

describe("pós-#306 — miniatura da evidência (EOI nos 3 alinhamentos)", () => {
  // JPEG mínimo terminado em FF D9, nos três alinhamentos de tamanho:
  // len%3=2 → "/9k=" · len%3=1 → "/2Q==" · len%3=0 → "/Z".
  const thumbnails = [
    "data:image/jpeg;base64,/9j/4AAQ/9k=",
    "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==",
    "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAf/Z",
  ];
  it("captura íntegra entra na evidência em qualquer alinhamento", () => {
    for (const thumbnail of thumbnails) {
      const evidence = buildBrowserEvidence({
        url: "https://example.com/",
        title: "Example Domain",
        controller: "human",
        actions: [],
        result: null,
        thumbnail,
      });
      expect(evidence.thumbnail).toBe(thumbnail);
    }
  });

  it("miniatura truncada continua recusada", () => {
    const evidence = buildBrowserEvidence({
      url: "https://example.com/",
      title: "Example Domain",
      controller: "human",
      actions: [],
      result: null,
      thumbnail: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD",
    });
    expect(evidence.thumbnail).toBeNull();
  });
});

function fakeProvider(): ComputerProvider {
  return {
    kind: "browserless",
    isConfigured: () => true,
    limits: () => ({ maxSessionMs: 110_000, maxConcurrentSessions: 99, monthlyBudgetUnits: 1000, notes: [] }),
    createSession: async ({ sessionId }): Promise<ComputerSession> => {
      let controller: "agent" | "human" = "agent";
      const snap = {
        sessionId: sessionId ?? "fake-1",
        provider: "browserless" as const,
        status: "ready" as const,
        createdAt: NOW,
        leaseExpiresAt: NOW + 110_000,
        lastSeenAt: NOW,
        unitsUsed: 0,
        error: null as string | null,
      };
      return {
        id: snap.sessionId,
        provider: snap.provider,
        snapshot: () => ({ ...snap, controller }),
        connectionInfo: (screenEndpoint: string, inputEndpoint: string) => ({
          ...snap,
          controller,
          screenTransport: "sse-screencast-proxy" as const,
          screenEndpoint,
          inputEndpoint,
        }),
        compareAndSetController: (from: "agent" | "human", to: "agent" | "human") => {
          if (controller !== from) return false;
          controller = to;
          return true;
        },
        executeAction: async () => undefined,
        subscribeScreen: () => () => undefined,
        getLastFrame: () => null,
        reconnect: async () => undefined,
        close: async () => undefined,
      } as unknown as ComputerSession;
    },
  };
}

describe("pós-#306 — durableView após encerrar em outra instância", () => {
  it("registro encerrado no durável → offline, nunca snapshot local 'ready'", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const managerA = new ComputerSessionManager({
      store,
      providerFactory: fakeProvider,
      now: () => NOW,
      channelInstance: "instance-a",
    });
    const managerB = new ComputerSessionManager({
      store,
      providerFactory: fakeProvider,
      now: () => NOW,
      channelInstance: "instance-b",
    });
    const reserved = await managerA.reserve({ conversationId: "conv-1", userId: "user-1" });
    expect(reserved.ok).toBe(true);
    expect((await managerA.durableView("conv-1", "user-1")).status).toBe("ready");

    // Encerra pela OUTRA instância (outra tela): o snapshot local de A
    // continua "ready", mas a view durável tem que dizer offline.
    await managerB.closeConversation("conv-1", "user-1");
    const view = await managerA.durableView("conv-1", "user-1");
    expect(view.status).toBe("offline");
    expect(view.sessionId).toBeNull();
  });
});
