/**
 * Rodada 6 — DURABILIDADE do fechamento local (caminho REAL, store injetado).
 *
 * O defeito corrigido: `closeLocal()` engolia falhas com `.catch(() => undefined)`
 * inclusive em `store.close()` — `closeForBot()` retornava sucesso sem
 * confirmação durável e `closeBotComputerSessionStrict()` arquivava o bot com
 * sessão viva.
 *
 * O que este suite prova (caminho real de fechamento local — NÃO é mock de
 * `closeForBot` lançando exceção; o store é uma implementação REAL
 * (MemorySessionStore) com injeção de falha só na confirmação durável):
 *  1. `store.close` falhando → a falha PROPAGA; o estado local NÃO é removido
 *     (retry encontra a mesma sessão); a linha continua viva no control plane;
 *  2. recuperação: com o store saudável, o MESMO fechamento converge (idempotente);
 *  3. falha FÍSICA do navegador remoto não invalida o encerramento (TTL do
 *     provedor cobre; o control plane é autoritativo);
 *  4. sem sessão viva → `false` (sucesso idempotente para o chamador);
 *  5. `closeAll` é best-effort EXPLÍCITO: falha de um não impede os demais;
 *  6. heartbeat com registro não-vivo + store falho → propaga; recuperado →
 *     estado local descartado só após o commit durável;
 *  7. isolamento: fechar o computador de um bot não afeta o de outro.
 */
import { describe, expect, it, vi } from "vitest";
import { ComputerSessionManager } from "../sessionManager";
import { MemorySessionStore, isLiveRecord, type SessionRecord } from "../store";
import type {
  ComputerBrowserAction,
  ComputerConnectionInfo,
  ComputerController,
  ComputerProvider,
  ComputerScreenFrame,
  ComputerSession,
  ComputerSessionSnapshot,
  ComputerProviderKind,
  CreateSessionOptions,
} from "../provider";

const NOW = 1_700_000_000_000;

/** Store REAL com injeção de falha APENAS na confirmação durável (store.close). */
class FlakyCloseStore extends MemorySessionStore {
  failClose = false;
  closeCalls = 0;
  async close(id: string, status: Parameters<MemorySessionStore["close"]>[1], error?: string | null) {
    this.closeCalls += 1;
    if (this.failClose) throw new Error("neon indisponível (falha injetada)");
    return super.close(id, status, error);
  }
}

/** Sessão falsa com fechamento físico controlável (data plane). */
class ControllableSession implements ComputerSession {
  readonly id: string;
  readonly provider: ComputerProviderKind = "browserless";
  physicalCloseFails = false;
  physicalCloseCalls = 0;
  closed = false;
  private controller: ComputerController = "agent";
  createdAt = NOW;
  leaseExpiresAt = NOW + 110_000;
  lastSeenAt = NOW;
  unitsUsed = 0;
  error: string | null = null;

  constructor(
    readonly conversationId: string,
    readonly userId: string,
    id?: string
  ) {
    this.id = id ?? `cmp-${Math.random().toString(36).slice(2)}`;
  }

  snapshot(): ComputerSessionSnapshot {
    return {
      sessionId: this.id,
      provider: this.provider,
      status: this.closed ? "closed" : "ready",
      controller: this.controller,
      createdAt: this.createdAt,
      leaseExpiresAt: this.leaseExpiresAt,
      lastSeenAt: this.lastSeenAt,
      unitsUsed: this.unitsUsed,
      error: this.error,
    };
  }

  connectionInfo(screenEndpoint: string, inputEndpoint: string): ComputerConnectionInfo {
    return {
      sessionId: this.id,
      provider: this.provider,
      status: this.snapshot().status,
      controller: this.controller,
      screenTransport: "sse-screencast-proxy",
      screenEndpoint,
      inputEndpoint,
    };
  }

  compareAndSetController(from: ComputerController, to: ComputerController): boolean {
    if (this.controller !== from) return false;
    this.controller = to;
    return true;
  }

  async executeAction(_action: ComputerBrowserAction): Promise<void> {
    void _action;
  }

  subscribeScreen(_listener: (frame: ComputerScreenFrame) => void): () => void {
    void _listener;
    return () => undefined;
  }

  getLastFrame(): ComputerScreenFrame | null {
    return null;
  }

  async reconnect(): Promise<void> {}

  async close(): Promise<void> {
    this.physicalCloseCalls += 1;
    if (this.physicalCloseFails) throw new Error("CDP desconectou (falha física injetada)");
    this.closed = true;
  }
}

function makeManager(store: FlakyCloseStore) {
  const created: ControllableSession[] = [];
  const provider: ComputerProvider = {
    kind: "browserless",
    isConfigured: () => true,
    limits: () => ({
      maxSessionMs: 110_000,
      maxConcurrentSessions: 3,
      monthlyBudgetUnits: 1000,
      notes: [],
    }),
    createSession: async ({ conversationId, userId, sessionId }: CreateSessionOptions) => {
      const session = new ControllableSession(conversationId, userId, sessionId);
      created.push(session);
      return session;
    },
  };
  const mgr = new ComputerSessionManager({
    now: () => NOW,
    providerFactory: () => provider,
    store,
  });
  return { mgr, created };
}

async function reserveBot(
  mgr: ComputerSessionManager,
  botId: string,
  conversationId = `conv-${botId}`
) {
  const result = await mgr.reserve({ conversationId, userId: "user-1", botId });
  if (!result.ok) throw new Error(`reserva falhou: ${result.reason}`);
  return result.session;
}

describe("closeLocal — confirmação durável sem falha silenciosa (caminho real)", () => {
  it("store.close falhando → closeForBot PROPAGA a falha e NÃO informa sucesso", async () => {
    const store = new FlakyCloseStore({ now: () => NOW });
    const { mgr } = makeManager(store);
    const session = await reserveBot(mgr, "bot-1");

    store.failClose = true;
    await expect(mgr.closeForBot("user-1", "bot-1")).rejects.toThrow("neon indisponível");

    // Estado local NÃO removido antes do commit durável: retry é possível.
    expect(mgr.activeFor("conv-bot-1", "user-1")?.id).toBe(session.id);
    // A linha continua VIVA no control plane (nenhum sucesso falso).
    const record: SessionRecord | null = await store.get(session.id);
    expect(isLiveRecord(record)).toBe(true);
    // O navegador físico já foi acionado (best-effort, cobre pelo TTL)…
    expect((session as ControllableSession).physicalCloseCalls).toBe(1);
  });

  it("recuperação: com o store saudável o MESMO fechamento converge (idempotente)", async () => {
    const store = new FlakyCloseStore({ now: () => NOW });
    const { mgr } = makeManager(store);
    const session = await reserveBot(mgr, "bot-1");

    store.failClose = true;
    // A falha é PROPAGADA ao chamador (rota/logs de request) — não engolida.
    await expect(mgr.closeForBot("user-1", "bot-1")).rejects.toThrow("neon indisponível");
    store.failClose = false;

    // Retry (como faz closeBotComputerSessionStrict): agora confirma.
    await expect(mgr.closeForBot("user-1", "bot-1")).resolves.toBe(true);
    expect(mgr.activeFor("conv-bot-1", "user-1")).toBeNull();
    const record = await store.get(session.id);
    expect(isLiveRecord(record)).toBe(false);
    expect(record?.closedAt).not.toBeNull();
  });

  it("falha FÍSICA do navegador remoto não invalida o encerramento durável", async () => {
    const store = new FlakyCloseStore({ now: () => NOW });
    const { mgr } = makeManager(store);
    const session = (await reserveBot(mgr, "bot-1")) as ControllableSession;
    session.physicalCloseFails = true;

    // Control plane confirma: sucesso (o TTL do provedor derruba o processo).
    await expect(mgr.closeForBot("user-1", "bot-1")).resolves.toBe(true);
    const record = await store.get(session.id);
    expect(isLiveRecord(record)).toBe(false);
    expect(mgr.activeFor("conv-bot-1", "user-1")).toBeNull();
  });

  it("sem sessão viva do bot → closeForBot = false (sucesso idempotente)", async () => {
    const store = new FlakyCloseStore({ now: () => NOW });
    const { mgr } = makeManager(store);
    await expect(mgr.closeForBot("user-1", "bot-sem-sessao")).resolves.toBe(false);
  });

  it("closeAll: falha de um fechamento NÃO impede os demais (best-effort explícito)", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const store = new FlakyCloseStore({ now: () => NOW });
      const { mgr, created } = makeManager(store);
      const s1 = await reserveBot(mgr, "bot-1");
      const s2 = await reserveBot(mgr, "bot-2");

      // Falha APENAS na confirmação da segunda sessão.
      const originalClose = store.close.bind(store);
      store.close = async (id, status, error) => {
        if (id === s2.id) throw new Error("neon indisponível");
        return originalClose(id, status, error);
      };

      await expect(mgr.closeAll()).resolves.toBeUndefined();

      const r1 = await store.get(s1.id);
      expect(isLiveRecord(r1)).toBe(false);
      const r2 = await store.get(s2.id);
      expect(isLiveRecord(r2)).toBe(true); // fica para o sweep por lease
      expect(consoleSpy).toHaveBeenCalled();
      expect(created).toHaveLength(2);
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("heartbeat com registro não-vivo + store falho → propaga; recuperado → estado local descartado após o commit", async () => {
    const store = new FlakyCloseStore({ now: () => NOW });
    const { mgr } = makeManager(store);
    const session = await reserveBot(mgr, "bot-1");

    // Outra instância/encerramento externo fechou o registro no control plane.
    await store.close(session.id, "closed");

    store.failClose = true;
    // O registro já está fechado, mas a CONFIRMAÇÃO do fechamento local
    // (store.close idempotente) ainda precisa ser durável: falha propaga.
    await expect(mgr.heartbeat(session)).rejects.toThrow("neon indisponível");
    expect(mgr.activeFor("conv-bot-1", "user-1")?.id).toBe(session.id);

    store.failClose = false;
    // false = esta instância não é dona do canal (sessão encerrada).
    await expect(mgr.heartbeat(session)).resolves.toBe(false);
    expect(mgr.activeFor("conv-bot-1", "user-1")).toBeNull();
  });

  it("isolamento: fechar o computador de um bot NÃO afeta a sessão viva de outro", async () => {
    const store = new FlakyCloseStore({ now: () => NOW });
    const { mgr } = makeManager(store);
    const s1 = await reserveBot(mgr, "bot-1");
    const s2 = await reserveBot(mgr, "bot-2");

    await expect(mgr.closeForBot("user-1", "bot-1")).resolves.toBe(true);

    expect(isLiveRecord(await store.get(s1.id))).toBe(false);
    expect(isLiveRecord(await store.get(s2.id))).toBe(true);
    expect(mgr.activeFor("conv-bot-2", "user-1")?.id).toBe(s2.id);
  });
});
