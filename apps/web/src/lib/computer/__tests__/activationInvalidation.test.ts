/**
 * JANELA DE ATIVAÇÃO LOCAL PÓS-CONFIRMAÇÃO (verificação de concorrência).
 *
 * Caminho sob teste: confirmReservation (leitura pontual) → localSessions.set.
 *
 * O que este suite prova (com barreiras determinísticas — nada é afirmado
 * sem reprodução):
 *  1. A confirmação da reserva é uma LEITURA; entre ela e o registro local
 *     existe uma janela real. O guard de lifecycle é assíncrono — a barreira
 *     retém uma leitura JÁ CAPTURADA (stale) enquanto o arquivamento comita e
 *     o strict close encerra o registro durável. A captura do arquivador não
 *     vê a entrada local que ainda não existia — `reserve()`/`ensureSession()`
 *     NÃO PODEM devolver uma sessão ativada localmente cujo registro
 *     persistente já foi fechado pelo ciclo de vida do bot.
 *  2. `ensureSession()` (caminho local) não reanexa uma sessão cujo registro
 *     durável foi fechado — o heartbeat a encerra e NADA é devolvido como
 *     ativa — nem sob falha de heartbeat (fail-closed; convergência no
 *     próximo acesso com o store recuperado).
 *  3. `MemorySessionStore.closeBotSessionFenced` decide e escreve na MESMA
 *     seção síncrona (guard sync): nenhum microtask entra entre o gate e a
 *     escrita — equivalente ao statement único (CTE) do Neon. Com guard
 *     assíncrono, fechamento concorrente durante a leitura em voo vira
 *     `already_closed` (idempotente) e geração divergente vira
 *     `fencing_refused` com a sessão permanecendo viva.
 */

import { describe, expect, it } from "vitest";
import { MemorySessionStore, type BotLifecycle, type SessionRecord, type SessionStore } from "../store";
import { ComputerSessionManager } from "../sessionManager";
import type { ComputerProvider, ComputerSession } from "../provider";

const NOW = 1_700_000_000_000;

type Harness = {
  manager: ComputerSessionManager;
  store: MemorySessionStore;
  /** Estado do ciclo de vida do bot (a MESMA fonte do gate e da confirmação). */
  agent: { archived: boolean; generation: number };
  releaseCreate: () => void;
  waitCreate: () => Promise<void>;
  /** Arma a barreira DENTRO do guard de lifecycle e devolve promise que
   *  resolve quando a leitura (stale, já capturada) entra nela. */
  waitLifecycleGate: () => Promise<void>;
  releaseLifecycleGate: () => void;
  created: () => number;
  closed: () => number;
  failGet: (on: boolean) => void;
};

function makeHarness(): Harness {
  const agent = { archived: false, generation: 7 };
  let lifecycleGate: Promise<void> | null = null;
  let releaseLifecycleGate: () => void = () => undefined;
  let resolveGateEntered: () => void = () => undefined;

  const store = new MemorySessionStore({
    now: () => NOW,
    botLifecycle: async ({ userId, botId }): Promise<BotLifecycle | null> => {
      if (botId !== "bot-1" || userId !== "user-1") return null;
      // Leitura CAPTURADA antes da barreira: simula uma consulta em voo que
      // envelhece enquanto o arquivamento comita em outra instância.
      const captured: BotLifecycle = {
        archived: agent.archived,
        status: agent.archived ? "archived" : "active",
        generation: agent.generation,
      };
      if (lifecycleGate) {
        resolveGateEntered();
        await lifecycleGate;
      }
      return captured;
    },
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

  const provider: ComputerProvider = {
    kind: "browserless",
    isConfigured: () => true,
    limits: () => ({ maxSessionMs: 110_000, maxConcurrentSessions: 99, monthlyBudgetUnits: 1000, notes: [] }),
    createSession: async ({ sessionId }): Promise<ComputerSession> => {
      resolveEntered();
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
          closed += 1;
        },
      } as unknown as ComputerSession;
    },
  };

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
    releaseCreate: () => releaseBarrier(),
    waitCreate: () => {
      createBarrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      return entered;
    },
    waitLifecycleGate: () => {
      lifecycleGate = new Promise<void>((resolve) => {
        releaseLifecycleGate = resolve;
      });
      return new Promise<void>((resolve) => {
        resolveGateEntered = resolve;
      });
    },
    releaseLifecycleGate: () => releaseLifecycleGate(),
    created: () => created,
    closed: () => closed,
    failGet: (on: boolean) => {
      failGet = on;
    },
  };
}

describe("Ativação local × invalidação pelo ciclo de vida do bot (janela pós-confirmação)", () => {
  it("REPRODUÇÃO (reserve): leitura de lifecycle stale na barreira + strict close do arquivamento durante a janela → NADA fica ativo localmente", async () => {
    const h = makeHarness();
    const createInFlight = h.waitCreate();
    const reserving = h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    await createInFlight;
    h.releaseCreate();

    // confirmReservation em voo: o get do registro passou (vivo) e a leitura
    // do lifecycle está retida na barreira com o valor PRÉ-arquivamento.
    await h.waitLifecycleGate();

    // Arquivamento (outra instância): commit (geração 8) e o strict close
    // encerra o registro durável. A captura do arquivador não vê nenhuma
    // entrada local (o registro local ainda não aconteceu).
    h.agent.archived = true;
    h.agent.generation = 8;
    const live = await h.store.findLiveByConversation("conv-a");
    expect(live).not.toBeNull();
    await h.store.close(live!.id, "closed", "strict close do arquivamento");

    h.releaseLifecycleGate();
    const result = await reserving;

    // INVARIANTE: nenhuma sessão pode ser ativada localmente depois de o
    // registro persistente ter sido fechado pelo ciclo de vida do bot.
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("RESERVATION_CANCELLED");
    expect(h.manager.activeFor("conv-a", "user-1")).toBeNull();
    expect(h.closed()).toBe(1); // navegador recém-criado foi descartado
    const record = await h.store.get(live!.id);
    expect(record?.closedAt).not.toBeNull(); // permanece encerrado (nada ressuscita)
  });

  it("REPRODUÇÃO (ensureSession re-attach): mesma corrida na reanexação entre instâncias → null + navegador descartado", async () => {
    const h = makeHarness();

    // Reserva durável criada por OUTRA instância (geração 7).
    const gate = await h.store.tryReserve({
      sessionId: "cmp-reattach-race",
      conversationId: "conv-a",
      userId: "user-1",
      provider: "browserless",
      leaseExpiresAt: NOW + 110_000,
      monthlyBudgetUnits: Number.POSITIVE_INFINITY,
      botId: "bot-1",
    });
    expect(gate).toEqual({ ok: true, authorizedGeneration: 7 });

    const createInFlight = h.waitCreate();
    const reattach = h.manager.ensureSession("conv-a", "user-1");
    await createInFlight;
    h.releaseCreate();
    await h.waitLifecycleGate();

    h.agent.archived = true;
    h.agent.generation = 8;
    await h.store.close("cmp-reattach-race", "closed", "strict close do arquivamento");

    h.releaseLifecycleGate();
    const session = await reattach;

    expect(session).toBeNull();
    expect(h.manager.activeFor("conv-a", "user-1")).toBeNull();
    expect(h.closed()).toBe(1); // navegador novo NUNCA fica utilizável
  });

  it("ensureSession NÃO reanexa sessão local cujo registro durável foi fechado pelo ciclo de vida (navegador local é encerrado)", async () => {
    const h = makeHarness();
    const result = await h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    expect(result.ok).toBe(true);
    const sessionId = result.ok ? result.session.id : null;

    // Outra instância arquivou: commit + strict close fecharam o registro.
    h.agent.archived = true;
    h.agent.generation = 8;
    await h.store.close(sessionId!, "closed", "strict close do arquivamento");

    const session = await h.manager.ensureSession("conv-a", "user-1");
    expect(session).toBeNull();
    expect(h.manager.activeFor("conv-a", "user-1")).toBeNull();
    expect(h.closed()).toBeGreaterThanOrEqual(1); // navegador local foi fechado pelo heartbeat
  });

  it("falha de heartbeat na re-attach é fail-closed: sem confirmação durável, ensureSession NÃO devolve a sessão local (e converge depois)", async () => {
    const h = makeHarness();
    const result = await h.manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-1" });
    expect(result.ok).toBe(true);

    h.failGet(true);
    const session = await h.manager.ensureSession("conv-a", "user-1");
    expect(session).toBeNull();

    // A falha foi de consulta (não de autorização): nada foi fechado; com o
    // store recuperado o MESMO acesso volta a funcionar (reconciliação).
    h.failGet(false);
    const recovered = await h.manager.ensureSession("conv-a", "user-1");
    expect(recovered).not.toBeNull();
    expect(h.closed()).toBe(0);
  });
});

describe("MemorySessionStore — fencing de fechamento seguro contra concorrência", () => {
  const seedBotSession = async (store: MemorySessionStore, sessionId: string) => {
    const gate = await store.tryReserve({
      sessionId,
      conversationId: "conv-a",
      userId: "user-1",
      provider: "browserless",
      leaseExpiresAt: NOW + 110_000,
      monthlyBudgetUnits: Number.POSITIVE_INFINITY,
      botId: "bot-1",
    });
    expect(gate).toEqual({ ok: true, authorizedGeneration: 5 });
  };

  it("guard SYNC: gate e escrita acontecem na MESMA seção síncrona — nenhum microtask entra entre o fence e o close", async () => {
    let generation = 5;
    const store = new MemorySessionStore({
      now: () => NOW,
      botLifecycle: () => ({ archived: false, status: "active", generation }),
    });
    await seedBotSession(store, "cmp-fence-sync");

    // Microtask concorrente agendada ANTES do fence: se houvesse yield entre
    // o gate e a escrita, ela ganharia a corrida (a geração mudaria no meio).
    queueMicrotask(() => {
      generation = 6;
    });

    const fencing = store.closeBotSessionFenced("user-1", "bot-1", "cmp-fence-sync", 5);
    // A seção síncrona do fence já aplicou a escrita ANTES de qualquer microtask.
    const during = await store.get("cmp-fence-sync");
    expect(during?.closedAt).not.toBeNull();
    expect(await fencing).toBe("closed");
  });

  it("guard ASSÍNCRONO: fechamento concorrente durante a leitura em voo → already_closed (idempotente, sem re-close nem rótulo errado)", async () => {
    let armed = false;
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const store = new MemorySessionStore({
      now: () => NOW,
      botLifecycle: async () => {
        if (!armed) return { archived: false, status: "active", generation: 5 };
        await gate;
        return { archived: false, status: "active", generation: 5 };
      },
    });
    await seedBotSession(store, "cmp-fence-async");
    armed = true;

    const fencing = store.closeBotSessionFenced("user-1", "bot-1", "cmp-fence-async", 5);
    // Fechamento concorrente (strict close de outra instância) durante a leitura.
    await store.close("cmp-fence-async", "closed", "strict close concorrente");
    releaseGate();

    expect(await fencing).toBe("already_closed");
  });

  it("guard ASSÍNCRONA com leitura STALE (captura geração 5, suspende, bot avança para 6, só depois retorna 5) → NÃO fecha com geração obsoleta (fail-safe)", async () => {
    let generation = 5;
    let armed = false;
    let hold: Promise<void> | null = null;
    let releaseHold: () => void = () => undefined;
    const store = new MemorySessionStore({
      now: () => NOW,
      botLifecycle: async () => {
        if (!armed) return { archived: false, status: "active", generation };
        // Captura ANTES de suspender: o valor retornado após o yield é STALE.
        const captured = generation;
        if (hold) {
          await hold;
          hold = null; // apenas a 1ª chamada suspensa
        }
        return { archived: false, status: "active", generation: captured };
      },
    });
    await seedBotSession(store, "cmp-fence-stale-capture");

    armed = true;
    hold = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    const fencing = store.closeBotSessionFenced("user-1", "bot-1", "cmp-fence-stale-capture", 5);
    // O bot avança (arquivamento comita, geração 6) ENQUANTO a consulta
    // está suspensa; ao resolver, a consulta devolve a geração antiga (5).
    generation = 6;
    releaseHold();

    // Uma consulta assíncrona sem garantia de atomicidade NUNCA autoriza
    // fechamento com geração potencialmente obsoleta: fail-safe é recusar.
    expect(await fencing).toBe("fencing_refused");
    const row = await store.get("cmp-fence-stale-capture");
    expect(row?.closedAt).toBeNull(); // a sessão permanece VIVA
  });

  it("geração divergente durante a leitura em voo → fencing_refused e a sessão permanece VIVA", async () => {
    let generation = 5;
    let armed = false;
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const store = new MemorySessionStore({
      now: () => NOW,
      botLifecycle: async () => {
        if (!armed) return { archived: false, status: "active", generation };
        await gate;
        return { archived: false, status: "active", generation };
      },
    });
    await seedBotSession(store, "cmp-fence-stale");
    armed = true;

    const fencing = store.closeBotSessionFenced("user-1", "bot-1", "cmp-fence-stale", 5);
    generation = 6; // arquivamento comita durante a leitura do fence
    releaseGate();

    expect(await fencing).toBe("fencing_refused");
    const row = await store.get("cmp-fence-stale");
    expect(row?.closedAt).toBeNull(); // nada de geração alheia é fechado
  });
});
