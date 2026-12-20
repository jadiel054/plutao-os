/**
 * Pós-#302: input/agente com canal de tela em outra instância.
 * O stream renova o lease do canal a cada 2s; o input caindo em outra
 * instância morria em CHANNEL_BUSY (0/15 caracteres). Agora beginHumanAction
 * faz attach efêmero (attachOnly) no mesmo browser e fecha só desanexando.
 * Evidência: resumo sem contradição quando todas as ações falharam.
 */
import { describe, expect, it } from "vitest";
import { MemorySessionStore } from "../store";
import { ComputerSessionManager } from "../sessionManager";
import type { ComputerProvider, ComputerSession } from "../provider";
import { buildBrowserEvidence } from "../browserEvidence";

const NOW = 1_700_000_000_000;

function makeProvider(calls: { attachOnly?: boolean }[], closed: { count: number }) {
  return (): ComputerProvider => ({
    kind: "kernel",
    isConfigured: () => true,
    limits: () => ({
      maxSessionMs: 1_800_000,
      maxConcurrentSessions: 1,
      monthlyBudgetUnits: 1000,
      notes: [],
    }),
    createSession: async (opts) => {
      calls.push({ attachOnly: opts.attachOnly });
      let controller: "agent" | "human" = "agent";
      const session = {
        id: opts.sessionId ?? "cmp-x",
        provider: "kernel",
        snapshot: () => ({
          sessionId: opts.sessionId ?? "cmp-x",
          provider: "kernel" as const,
          status: "ready" as const,
          controller,
          createdAt: NOW,
          leaseExpiresAt: NOW + 1_800_000,
          lastSeenAt: NOW,
          unitsUsed: 0,
          error: null,
          pageUrl: "https://duckduckgo.com/",
          pageTitle: "DuckDuckGo",
        }),
        connectionInfo: (screenEndpoint: string, inputEndpoint: string) => ({
          sessionId: opts.sessionId ?? "cmp-x",
          provider: "kernel" as const,
          status: "ready" as const,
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
        executeAction: async () => ({
          pageUrl: "https://duckduckgo.com/",
          pageTitle: "DuckDuckGo",
        }),
        subscribeScreen: () => () => undefined,
        getLastFrame: () => null,
        reconnect: async () => undefined,
        close: async () => {
          closed.count += 1;
        },
      } as unknown as ComputerSession;
      return session;
    },
  });
}

describe("attach efêmero entre instâncias (pós-#302)", () => {
  it("beginHumanAction em outra instância anexa sem disputar o lease e reaproveita o attach entre ações", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const callsA: { attachOnly?: boolean }[] = [];
    const callsB: { attachOnly?: boolean }[] = [];
    const closedB = { count: 0 };
    const a = new ComputerSessionManager({
      now: () => NOW,
      store,
      channelInstance: "instancia-stream",
      providerFactory: makeProvider(callsA, { count: 0 }),
    });
    const b = new ComputerSessionManager({
      now: () => NOW,
      store,
      channelInstance: "instancia-input",
      providerFactory: makeProvider(callsB, closedB),
    });

    const reserved = await a.reserve({ conversationId: "conv-1", userId: "user-1" });
    expect(reserved.ok).toBe(true);
    const takeover = await a.takeHumanControl("conv-1", "user-1");
    expect(takeover.ok).toBe(true);

    const begin = await b.beginHumanAction("conv-1", "user-1");
    expect(begin.ok).toBe(true);
    expect(callsB).toEqual([{ attachOnly: true }]);
    if (begin.ok) {
      const result = await begin.session.executeAction({
        kind: "key",
        type: "press",
        text: "teste302abcde12",
      });
      expect(result?.pageTitle).toBe("DuckDuckGo");
      await b.endHumanAction(begin.session.id, begin.actionId);
    }
    // Attach fica quente entre ações: não fecha no fim de cada clique/
    // tecla (era um attach CDP novo por ação) e a próxima ação reusa.
    expect(closedB.count).toBe(0);
    const begin2 = await b.beginHumanAction("conv-1", "user-1");
    expect(begin2.ok).toBe(true);
    expect(callsB).toEqual([{ attachOnly: true }]);
    if (begin2.ok) await b.endHumanAction(begin2.session.id, begin2.actionId);
    expect(closedB.count).toBe(0);
    b.resetForTests();
    expect(closedB.count).toBe(1);
  });

  it("resumo de evidência sem contradição quando tudo falhou", () => {
    const evidence = buildBrowserEvidence({
      url: "https://duckduckgo.com/",
      title: "DuckDuckGo",
      controller: "human",
      actions: [
        { at: NOW, kind: "key", detail: "digitou texto (15 caractere(s))", ok: false },
      ],
      result: null,
      thumbnail: null,
    });
    expect(evidence.summary).toContain("duckduckgo.com");
    expect(evidence.summary).toContain("Tentativa(s) sem concluir");
    expect(evidence.summary).not.toContain("Nenhuma ação registrada");
  });
});
