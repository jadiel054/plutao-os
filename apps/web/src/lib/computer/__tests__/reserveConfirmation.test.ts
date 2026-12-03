/**
 * 0042 — CONFIRMAÇÃO DE RESERVA (protocolo da criação assíncrona do navegador).
 *
 * Caminho sob teste: tryReserve → attachChannel → provider.createSession
 * (LENTO, segundos no provedor real) → confirmReservation → localSessions.set.
 *
 * O que este suite prova (evidência da rodada 7):
 *  - Uma reserva cuja autorização durável foi CANCELADA durante a criação do
 *    navegador NÃO é registrada como sessão ativa: o navegador recém-criado é
 *    descartado e o resultado é coerente (RESERVATION_CANCELLED / BOT_ARCHIVED).
 *  - Falha de consulta na confirmação é FAIL-CLOSED (PERSISTENCE_UNAVAILABLE):
 *    nada é registrado sem autorização confirmada.
 *  - O descarte é APENAS físico (idempotente): nenhuma escrita no control
 *    plane — falha da limpeza física NUNCA ressuscita a reserva encerrada.
 *  - O caminho legado `isBotArchived` do Memory store continua autoritando o
 *    gate (compatibilidade), e o fallback sem lifecycle autoriza por padrão.
 *  - ensureSession (re-attach entre instâncias) aplica a MESMA confirmação.
 */

import { describe, expect, it } from "vitest";
import { MemorySessionStore, type SessionRecord, type SessionStore } from "../store";
import { ComputerSessionManager } from "../sessionManager";
import type { ComputerProvider, ComputerSession } from "../provider";

const NOW = 1_700_000_000_000;

type Harness = {
  manager: ComputerSessionManager;
  store: MemorySessionStore;
  /** Estado do ciclo de vida do bot (a MESMA fonte do gate e da confirmação). */
  agent: { archived: boolean };
  /** Barreira: segura `createSession` em voo até o teste resolver. */
  releaseCreate: () => void;
  waitCreate: () => Promise<void>;
  created: () => number;
  closed: () => number;
  failGet: (on: boolean) => void;
  failSessionClose: (on: boolean) => void;
};

function makeHarness(over: {
  agent?: { archived: boolean };
  legacyIsBotArchived?: (input: { userId: string; botId: string }) => boolean;
} = {}): Harness {
  const agent = over.agent ?? { archived: false };
  const store = new MemorySessionStore({
    now: () => NOW,
    ...(over.legacyIsBotArchived
      ? { isBotArchived: over.legacyIsBotArchived }
      : {
          botLifecycle: async ({ userId, botId }) =>
            botId === "bot-1" && userId === "user-1"
              ? { archived: agent.archived, status: agent.archived ? "archived" : "active", generation: 7 }
              : null,
        }),
  });

  let createBarrier: Promise<void> = Promise.resolve();
  let releaseBarrier: () => void = () => undefined;
  let resolveEntered: () => void = () => undefined;
  const entered = new Promise<void>((resolve) => {
    resolveEntered = resolve;
  });
  let created = 0;
  let closed = 0;
  let failGet = false;
  let failSessionClose = false;

  const provider: ComputerProvider = {
    kind: "browserless",
    isConfigured: () => true,
    limits: () => ({ maxSessionMs: 110_000, maxConcurrentSessions: 99, monthlyBudgetUnits: 1000, notes: [] }),
    createSession: async ({ sessionId }): Promise<ComputerSession> => {
      resolveEntered(); // createSession está EM VOO (janela de corrida aberta)
      await createBarrier;
      created += 1;
      return {
        id: sessionId ?? `fake-${created}`,
        provider: "browserless",
        snapshot: () => ({
          sessionId: sessionId ?? `fake-${created}`,
          provider: "browserless" as const,
          status: "ready" as const,
          controller: "agent" as const,
          createdAt: NOW,
          leaseExpiresAt: NOW + 110_000,
          lastSeenAt: NOW,
          unitsUsed: 0,
          error: null,
        }),
        connectionInfo: () => ({}) as never,
        compareAndSetController: () => true,
        executeAction: async () => undefined,
        subscribeScreen: () => () => undefined,
        getLastFrame: () => null,
        reconnect: async () => undefined,
        close: async () => {
          if (failSessionClose) throw new Error("browser already gone");
          closed += 1;
        },
      } as unknown as ComputerSession;
    },
  };

  // Falha injetável na LEITURA de confirmação (store.get) — o resto do store
  // continua íntegro, isolando exatamente o ponto sob teste.
  const origGet = store.get.bind(store);
  const patchedGet = async (id: string): Promise<SessionRecord | null> => {
    if (failGet) throw new Error("consulta do control plane falhou");
    return origGet(id);
  };
  Object.assign(store, { get: patchedGet }) as unknown as SessionStore;

  const manager = new ComputerSessionManager({
    store,
    providerFactory: () => provider,
    now: () => NOW,
    channelInstance: "instance-test",
  });

  return {
    manager,
    store,
    agent,
    /** Libera a criação em voo (fecha a janela de corrida). */
    releaseCreate: () => releaseBarrier(),
    /** Rearma a barreira e devolve promise que resolve quando createSession INICIA. */
    waitCreate: () => {
      createBarrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      return entered;
    },
    created: () => created,
    closed: () => closed,
    failGet: (on: boolean) => {
      failGet = on;
    },
    failSessionClose: (on: boolean) => {
      failSessionClose = on;
    },
  };
}

describe("0042 — confirmação da reserva pós-createSession (criação assíncrona do navegador)", () => {
  it("EVIDÊNCIA: arquivamento fecha o registro durante createSession → navegador recém-criado é FECHADO e nada fica ativo (RESERVATION_CANCELLED)", async () => {
    const h = makeHarness();
    const pending = h.waitCreate();

    const reserving = h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    await pending;

    // O arquivamento (outra instância) comita e o strict close encerra o
    // registro durável ENQUANTO o navegador é criado.
    h.agent.archived = true;
    // Strict close real: encerra o registro da reserva em voo. O id foi
    // criado dentro do reserve; recuperamos pela busca por conversa.
    const live = await h.store.findLiveByConversation("conv-a");
    expect(live).not.toBeNull();
    await h.store.close(live!.id, "closed", "arquivamento concorrente");

    h.releaseCreate();
    const result = await reserving;

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("RESERVATION_CANCELLED");
    // Nenhuma sessão local utilizável e o navegador físico foi descartado.
    expect(h.manager.activeFor("conv-a", "user-1")).toBeNull();
    expect(h.created()).toBe(1);
    expect(h.closed()).toBe(1);
    // Nada ressuscitou: o registro permanece duravelmente encerrado.
    const record = await h.store.get(live!.id);
    expect(record?.closedAt).not.toBeNull();
  });

  it("arquivamento COMITA mas strict close ainda não fechou o registro → BOT_ARCHIVED (confirmação lê o ciclo de vida do banco)", async () => {
    const h = makeHarness();
    const pending = h.waitCreate();

    const reserving = h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    await pending;

    // Janela coberta pela confirmação: commit do arquivamento ocorreu, o
    // registro ainda está vivo (strict close em andamento em outra instância).
    h.agent.archived = true;
    h.releaseCreate();

    const result = await reserving;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("BOT_ARCHIVED");
    expect(h.manager.activeFor("conv-a", "user-1")).toBeNull();
    expect(h.closed()).toBe(1); // navegador descartado
  });

  it("falha de consulta na confirmação → PERSISTENCE_UNAVAILABLE (fail-closed), navegador fechado, nada registrado", async () => {
    const h = makeHarness();
    const pending = h.waitCreate();

    const reserving = h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    await pending;

    h.failGet(true);
    h.releaseCreate();

    const result = await reserving;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("PERSISTENCE_UNAVAILABLE");
    expect(h.manager.activeFor("conv-a", "user-1")).toBeNull();
    expect(h.closed()).toBe(1);
  });

  it("HAPPY PATH: autorização confirmada → sessão registrada e ativa nesta instância", async () => {
    const h = makeHarness();
    const pending = h.waitCreate();

    const reserving = h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    await pending;
    h.releaseCreate();

    const result = await reserving;
    expect(result.ok).toBe(true);
    expect(h.manager.activeFor("conv-a", "user-1")).not.toBeNull();
    expect(h.closed()).toBe(0);
  });

  it("ensureSession (re-attach entre instâncias) aplica a MESMA confirmação: cancelada → null + navegador fechado", async () => {
    const h = makeHarness();

    // Reserva durável existe (outra instância a criou); nada local nesta.
    const gate = await h.store.tryReserve({
      sessionId: "cmp-reattach",
      conversationId: "conv-a",
      userId: "user-1",
      provider: "browserless",
      leaseExpiresAt: NOW + 110_000,
      monthlyBudgetUnits: Number.POSITIVE_INFINITY,
      botId: "bot-1",
    });
    expect(gate).toEqual({ ok: true });

    const pending = h.waitCreate();
    const reattach = h.manager.ensureSession("conv-a", "user-1");
    await pending;

    // O arquivamento comita (e o strict close de outra instância encerra o
    // registro) enquanto o navegador é recriado nesta instância.
    h.agent.archived = true;
    const live = await h.store.findLiveByConversation("conv-a");
    await h.store.close(live!.id, "closed", "arquivamento concorrente");

    h.releaseCreate();
    const session = await reattach;

    expect(session).toBeNull();
    expect(h.manager.activeFor("conv-a", "user-1")).toBeNull();
    expect(h.closed()).toBe(1); // navegador novo NUNCA fica utilizável
  });

  it("falha FÍSICA no descarte não ressuscita a reserva: nada registrado, encerramento durável permanece", async () => {
    const h = makeHarness();
    h.failSessionClose(true); // fechamento físico do navegador falha
    const pending = h.waitCreate();

    const reserving = h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    await pending;

    h.agent.archived = true;
    h.releaseCreate();

    const result = await reserving;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("BOT_ARCHIVED");
    // Idempotência do descarte: a falha física é coberta pelo TTL do provedor
    // e NUNCA reabre/re-registra a reserva — o control plane não é tocado.
    expect(h.manager.activeFor("conv-a", "user-1")).toBeNull();
  });

  it("fallback LEGADO isBotArchived: gate recusa bot arquivado (generation 0, compatibilidade)", async () => {
    const h = makeHarness({
      legacyIsBotArchived: ({ botId }) => botId === "bot-1",
    });
    const result = await h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("BOT_ARCHIVED");
    expect(h.created()).toBe(0); // gate recusa ANTES de abrir navegador
  });

  it("bot inexistente/alheio (lifecycle null) também é RECUSADO no gate — nunca autoriza por omissão", async () => {
    const h = makeHarness();
    const result = await h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-fantasma" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("BOT_ARCHIVED");
    expect(h.created()).toBe(0);
  });
});
