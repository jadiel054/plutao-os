/**
 * Fluxo completo sessão/limite (2026-12-28) — transferência da vaga
 * genérica: resíduo ocioso do próprio dono transfere sozinho; controle
 * humano, espera de login, uso recente e outro usuário nunca são
 * roubados; lease não estica por heartbeat/re-attach; a view nomeia
 * "outra conversa" em vez de mentir "desligado".
 */
import { describe, expect, it } from "vitest";
import { ComputerSessionManager } from "../sessionManager";
import { MemorySessionStore } from "../store";
import type {
  ComputerProvider,
  ComputerSession,
  ComputerSessionSnapshot,
} from "../provider";

const NOW = 1_700_000_000_000;

function makeHarness(options: { loginGate?: (conversationId: string) => boolean } = {}) {
  let now = NOW;
  const sessions: Array<ComputerSession & { closed: boolean; leaseExpiresAt: number }> = [];
  const store = new MemorySessionStore({
    now: () => now,
    hasPendingLoginGate: options.loginGate,
  });
  const provider: ComputerProvider = {
    kind: "browserless",
    isConfigured: () => true,
    limits: () => ({
      maxSessionMs: 30 * 60_000,
      maxConcurrentSessions: 1,
      monthlyBudgetUnits: 1000,
      notes: [],
    }),
    createSession: async ({ sessionId }) => {
      const session: ComputerSession & { closed: boolean; leaseExpiresAt: number } = {
        id: sessionId ?? `fake-${sessions.length}`,
        provider: "browserless" as const,
        closed: false,
        leaseExpiresAt: now + 30 * 60_000,
        snapshot(): ComputerSessionSnapshot {
          return {
            sessionId: session.id,
            provider: "browserless",
            status: session.closed ? "closed" : "ready",
            controller: "agent",
            createdAt: NOW,
            leaseExpiresAt: session.leaseExpiresAt,
            lastSeenAt: now,
            unitsUsed: 0,
            error: null,
          };
        },
        connectionInfo: (screenEndpoint: string, inputEndpoint: string) => ({
          sessionId: session.id,
          provider: "browserless" as const,
          status: "ready" as const,
          controller: "agent" as const,
          screenTransport: "sse-screencast-proxy" as const,
          screenEndpoint,
          inputEndpoint,
        }),
        compareAndSetController: () => true,
        executeAction: async () => undefined,
        subscribeScreen: () => () => undefined,
        getLastFrame: () => null,
        reconnect: async () => undefined,
        close: async () => {
          session.closed = true;
        },
      };
      sessions.push(session);
      return session;
    },
  };
  const manager = new ComputerSessionManager({
    now: () => now,
    providerFactory: () => provider,
    store,
    channelInstance: "inst-A",
  });
  return {
    manager,
    store,
    sessions,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("transferência da vaga genérica (fluxo completo 2026-12-28)", () => {
  it("resíduo ocioso do próprio dono em outra conversa transfere e reserva", async () => {
    const h = makeHarness();
    const first = await h.manager.reserve({ conversationId: "conv-1", userId: "user-1" });
    expect(first.ok).toBe(true);
    h.advance(60_000); // canal expirado + ociosa além do limiar
    const second = await h.manager.reserve({ conversationId: "conv-2", userId: "user-1" });
    expect(second.ok).toBe(true);
    // Anterior fechada duravelmente e fisicamente; vaga é da conv-2.
    expect(h.sessions[0]!.closed).toBe(true);
    expect((await h.store.findLiveGeneric())?.conversationId).toBe("conv-2");
    expect(h.manager.activeFor("conv-1", "user-1")).toBeNull();
    expect(h.manager.activeFor("conv-2", "user-1")).not.toBeNull();
  });

  it("uso recente/canal vivo NÃO transfere: SESSION_LIMIT nomeado com elsewhere", async () => {
    const h = makeHarness();
    await h.manager.reserve({ conversationId: "conv-1", userId: "user-1" });
    const second = await h.manager.reserve({ conversationId: "conv-2", userId: "user-1" });
    expect(second).toMatchObject({
      ok: false,
      reason: "SESSION_LIMIT",
      elsewhere: { conversationId: "conv-1", blockedBy: "active", canTransfer: false },
    });
    expect(h.sessions[0]!.closed).toBe(false);
  });

  it("controle humano nunca é roubado, nem ocioso, nem pela ação explícita", async () => {
    const h = makeHarness();
    await h.manager.reserve({ conversationId: "conv-1", userId: "user-1" });
    expect((await h.manager.takeHumanControl("conv-1", "user-1")).ok).toBe(true);
    h.advance(10 * 60_000);
    const second = await h.manager.reserve({ conversationId: "conv-2", userId: "user-1" });
    expect(second).toMatchObject({
      ok: false,
      reason: "SESSION_LIMIT",
      elsewhere: { blockedBy: "human", canTransfer: false },
    });
    expect(await h.manager.closePreviousGeneric("user-1", "conv-2")).toBe(false);
    expect((await h.store.findLiveGeneric())?.conversationId).toBe("conv-1");
  });

  it("outro usuário não transfere nem vê a conversa dona", async () => {
    const h = makeHarness();
    await h.manager.reserve({ conversationId: "conv-1", userId: "user-1" });
    h.advance(10 * 60_000);
    const second = await h.manager.reserve({ conversationId: "conv-2", userId: "user-2" });
    expect(second).toMatchObject({
      ok: false,
      reason: "SESSION_LIMIT",
      elsewhere: { conversationId: null, blockedBy: "other_user", canTransfer: false },
    });
    expect(await h.manager.closePreviousGeneric("user-2", "conv-2")).toBe(false);
    expect((await h.store.findLiveGeneric())?.conversationId).toBe("conv-1");
  });

  it("espera de login pendente bloqueia a automática; ação explícita do dono fecha", async () => {
    const h = makeHarness({ loginGate: (id) => id === "conv-1" });
    await h.manager.reserve({ conversationId: "conv-1", userId: "user-1" });
    h.advance(10 * 60_000);
    const second = await h.manager.reserve({ conversationId: "conv-2", userId: "user-1" });
    expect(second).toMatchObject({ ok: false, reason: "SESSION_LIMIT" });
    expect((await h.store.findLiveGeneric())?.conversationId).toBe("conv-1");
    // Botão "Encerrar anterior e ligar aqui" (confirmação na tela).
    expect(await h.manager.closePreviousGeneric("user-1", "conv-2")).toBe(true);
    expect(await h.store.findLiveGeneric()).toBeNull();
    const third = await h.manager.reserve({ conversationId: "conv-2", userId: "user-1" });
    expect(third.ok).toBe(true);
  });

  it("durableView nomeia outra conversa (dono vê onde; estranho só 'ocupado')", async () => {
    const h = makeHarness();
    await h.manager.reserve({ conversationId: "conv-1", userId: "user-1" });
    const mine = await h.manager.durableView("conv-2", "user-1");
    expect(mine.status).toBe("offline");
    expect(mine.activeElsewhere).toBe(true);
    expect(mine.elsewhere).toMatchObject({ conversationId: "conv-1" });
    const stranger = await h.manager.durableView("conv-2", "user-2");
    expect(stranger.activeElsewhere).toBe(true);
    expect(stranger.elsewhere).toMatchObject({
      conversationId: null,
      blockedBy: "other_user",
    });
    const free = makeHarness();
    const empty = await free.manager.durableView("conv-9", "user-1");
    expect(empty.activeElsewhere).toBe(false);
    expect(empty.elsewhere).toBeNull();
  });

  it("heartbeat/re-attach não estica o lease além do teto; vencido encerra", async () => {
    const h = makeHarness();
    const res = await h.manager.reserve({ conversationId: "conv-1", userId: "user-1" });
    expect(res.ok).toBe(true);
    const session = h.sessions[0]!;
    const originalLease = NOW + 30 * 60_000;
    // Re-attach nasceu com prazo novo bem maior: o durável não acompanha.
    session.leaseExpiresAt = NOW + 999 * 60_000;
    expect(await h.manager.heartbeat(session)).toBe(true);
    expect((await h.store.findLiveGeneric())?.leaseExpiresAt).toBe(originalLease);
    h.advance(31 * 60_000);
    expect(await h.manager.heartbeat(session)).toBe(false);
    expect(await h.store.findLiveGeneric()).toBeNull();
  });
});
