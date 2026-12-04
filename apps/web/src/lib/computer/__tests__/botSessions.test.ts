/**
 * 0041 — Escritório Digital: COMPUTADOR INDEPENDENTE POR BOT.
 *
 * O que este suite prova:
 *  - CONCORRÊNCIA: 3 bots do mesmo usuário reservam em paralelo; o MESMO bot
 *    2× (sequencial e concorrente) falha com SESSION_LIMIT; duas instâncias
 *    Vercel (dois managers, UM store) correndo para o mesmo bot têm
 *    exatamente UM vencedor; após expiração de lease o bot volta a reservar.
 *  - ISOLAMENTO: fechar um bot não encerra os outros; sessão genérica e
 *    sessão de bot têm políticas separadas (nenhuma bloqueia a outra);
 *    durableViewForBot cross-user não vaza a sessão; controle humano é
 *    exclusivo POR SESSÃO.
 *  - PERSISTÊNCIA: a sessão sobrevive a "reinício" (novo manager, mesmo
 *    store); falha de banco em produção NÃO é sucesso (fail-closed);
 *    cotas são somadas entre sessões (sem duplicidade) e bloqueiam quando
 *    esgotadas.
 *  - NEON: o INSERT carrega bot_id e o banco recusa a 2ª sessão viva do
 *    mesmo bot (23505 → SESSION_LIMIT); findLiveByBot filtra user+bot.
 *
 * O MemorySessionStore reproduz a MESMA semântica dos índices parciais
 * únicos do PostgreSQL — o gate de concorrência real em produção vive no
 * banco (migration 0041), nunca em "if" no TypeScript.
 */
import { describe, expect, it } from "vitest";
import type { Db } from "@plutao/db";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  EXPIRE_TOLERANCE_MS,
  MemorySessionStore,
  NeonSessionStore,
  PersistenceUnavailableError,
  ResilientSessionStore,
  type SessionStore,
} from "../store";
import { ComputerSessionManager } from "../sessionManager";
import type { ComputerProvider, ComputerSession } from "../provider";

const NOW = 1_700_000_000_000;

/* ------------------------------------------------------------------ */
/* Provider fake (sem rede) — igual aos suites de control plane        */
/* ------------------------------------------------------------------ */

type Counters = { created: number };

function fakeProviderFactory(counter: Counters, monthlyBudgetUnits = 1000): () => ComputerProvider {
  return (): ComputerProvider => ({
    kind: "browserless",
    isConfigured: () => true,
    limits: () => ({ maxSessionMs: 110_000, maxConcurrentSessions: 99, monthlyBudgetUnits, notes: [] }),
    createSession: async ({ sessionId }): Promise<ComputerSession> => {
      counter.created += 1;
      let controller: "agent" | "human" = "agent";
      const snap = {
        sessionId: sessionId ?? `fake-${counter.created}`,
        provider: "browserless" as const,
        status: "ready" as const,
        get controller() {
          return controller;
        },
        createdAt: NOW,
        leaseExpiresAt: NOW + 110_000,
        lastSeenAt: NOW,
        unitsUsed: 0,
        error: null as string | null,
      };
      const session: ComputerSession = {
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
      return session;
    },
  });
}

function makeManager(
  store: SessionStore,
  providerFactory: () => ComputerProvider,
  channelInstance?: string,
  now?: () => number
) {
  return new ComputerSessionManager({
    store,
    providerFactory,
    now: now ?? (() => NOW),
    channelInstance: channelInstance ?? `instance-${Math.random().toString(36).slice(2, 8)}`,
  });
}

/* ------------------------------------------------------------------ */
/* CONCORRÊNCIA                                                        */
/* ------------------------------------------------------------------ */

describe("0041 — computador por bot: concorrência (gate no store, semântica dos índices)", () => {
  it("três bots do mesmo usuário reservam computadores SIMULTANEAMENTE", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const manager = makeManager(store, fakeProviderFactory(counter));

    const results = await Promise.all([
      manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" }),
      manager.reserve({ conversationId: "conv-b", userId: "user-1", botId: "bot-b" }),
      manager.reserve({ conversationId: "conv-c", userId: "user-1", botId: "bot-c" }),
    ]);

    expect(results.map((r) => r.ok)).toEqual([true, true, true]);
    const viewA = await manager.durableViewForBot("user-1", "bot-a");
    const viewB = await manager.durableViewForBot("user-1", "bot-b");
    const viewC = await manager.durableViewForBot("user-1", "bot-c");
    expect(viewA.sessionId).not.toBeNull();
    expect(viewB.sessionId).not.toBeNull();
    expect(viewC.sessionId).not.toBeNull();
    expect(new Set([viewA.sessionId, viewB.sessionId, viewC.sessionId]).size).toBe(3);
    expect(viewA.botId).toBe("bot-a");
    expect(viewB.botId).toBe("bot-b");
    expect(viewC.botId).toBe("bot-c");
  });

  it("o MESMO bot tentando duas sessões (sequencial e concorrente) falha com SESSION_LIMIT", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const manager = makeManager(store, fakeProviderFactory(counter));

    const first = await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });
    expect(first.ok).toBe(true);
    const second = await manager.reserve({ conversationId: "conv-b", userId: "user-1", botId: "bot-a" });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe("SESSION_LIMIT");

    // Concorrente: exatamente um vencedor em corrida real.
    const racing = await Promise.all([
      manager.reserve({ conversationId: "conv-c", userId: "user-1", botId: "bot-race" }),
      manager.reserve({ conversationId: "conv-d", userId: "user-1", botId: "bot-race" }),
      manager.reserve({ conversationId: "conv-e", userId: "user-1", botId: "bot-race" }),
    ]);
    expect(racing.filter((r) => r.ok).length).toBe(1);
    expect(racing.filter((r) => !r.ok && r.reason === "SESSION_LIMIT").length).toBe(2);
  });

  it("duas instâncias Vercel (dois managers, UM store) correndo para o MESMO bot: um vencedor", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const provider = fakeProviderFactory(counter);
    const instance1 = makeManager(store, provider, "vercel-iad-1");
    const instance2 = makeManager(store, provider, "vercel-gru-2");

    const results = await Promise.all([
      instance1.reserve({ conversationId: "conv-1", userId: "user-1", botId: "bot-a" }),
      instance2.reserve({ conversationId: "conv-2", userId: "user-1", botId: "bot-a" }),
    ]);
    const winners = results.filter((r) => r.ok);
    expect(winners.length).toBe(1);
    expect(results.filter((r) => !r.ok && r.reason === "SESSION_LIMIT").length).toBe(1);

    // A view durável do bot é a MESMA para as duas instâncias (fonte no store).
    const view1 = await instance1.durableViewForBot("user-1", "bot-a");
    const view2 = await instance2.durableViewForBot("user-1", "bot-a");
    expect(view1.sessionId).toBe(view2.sessionId);
  });

  it("usuários diferentes podem reservar o MESMO bot id (isolamento por userId)", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const manager = makeManager(store, fakeProviderFactory(counter));

    const r1 = await manager.reserve({ conversationId: "conv-1", userId: "user-1", botId: "bot-x" });
    const r2 = await manager.reserve({ conversationId: "conv-2", userId: "user-2", botId: "bot-x" });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
  });

  it("expiração de lease libera o bot para nova reserva (sweep + recuperação)", async () => {
    let now = NOW;
    const store = new MemorySessionStore({ now: () => now });
    const counter = { created: 0 };
    // Manager no MESMO relógio mutável do store: no tempo real ambos avançam
    // juntos; fixar o manager em NOW faria a nova reserva nascer com lease
    // já expirado (attachChannel → NOT_FOUND), um artefato de teste.
    const manager = makeManager(store, fakeProviderFactory(counter), undefined, () => now);

    const first = await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });
    expect(first.ok).toBe(true);

    // Lease (110s) + tolerância expiram; o sweep fecha a sessão órfã.
    now = NOW + 110_000 + EXPIRE_TOLERANCE_MS + 1_000;
    const swept = await store.sweepExpired();
    expect(swept).toBe(1);

    const again = await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });
    expect(again.ok).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* POLÍTICAS SEPARADAS: genérica × bots                                */
/* ------------------------------------------------------------------ */

describe("0041 — política da sessão genérica separada da equipe de bots", () => {
  it("sessão genérica viva NÃO bloqueia bots; sessão de bot NÃO bloqueia a genérica", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const manager = makeManager(store, fakeProviderFactory(counter));

    const generic = await manager.reserve({ conversationId: "conv-nix", userId: "user-1" });
    expect(generic.ok).toBe(true);

    const bot = await manager.reserve({ conversationId: "conv-bot", userId: "user-1", botId: "bot-a" });
    expect(bot.ok).toBe(true);

    // Outra genérica continua bloqueada (política da 0031 preservada).
    const generic2 = await manager.reserve({ conversationId: "conv-nix-2", userId: "user-1" });
    expect(generic2.ok).toBe(false);
    if (!generic2.ok) expect(generic2.reason).toBe("SESSION_LIMIT");

    // Outro bot continua livre.
    const bot2 = await manager.reserve({ conversationId: "conv-bot-2", userId: "user-1", botId: "bot-b" });
    expect(bot2.ok).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* ISOLAMENTO                                                          */
/* ------------------------------------------------------------------ */

describe("0041 — isolamento entre bots, usuários e controle humano", () => {
  it("fechar a sessão de um bot NÃO encerra as sessões dos outros", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const manager = makeManager(store, fakeProviderFactory(counter));

    await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });
    await manager.reserve({ conversationId: "conv-b", userId: "user-1", botId: "bot-b" });

    const closed = await manager.closeForBot("user-1", "bot-a");
    expect(closed).toBe(true);

    const viewA = await manager.durableViewForBot("user-1", "bot-a");
    const viewB = await manager.durableViewForBot("user-1", "bot-b");
    expect(viewA.status).toBe("offline");
    expect(viewB.status).toBe("ready");
    expect(viewB.sessionId).not.toBeNull();
  });

  it("closeForBot de usuário errado NÃO fecha a sessão alheia (ownership)", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const manager = makeManager(store, fakeProviderFactory(counter));

    await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });

    const closed = await manager.closeForBot("user-2", "bot-a");
    expect(closed).toBe(false);
    const view = await manager.durableViewForBot("user-1", "bot-a");
    expect(view.status).toBe("ready");
  });

  it("durableViewForBot NÃO vaza a sessão para outro usuário (cross-user)", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const manager = makeManager(store, fakeProviderFactory(counter));

    await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });

    const other = await manager.durableViewForBot("user-2", "bot-a");
    expect(other.status).toBe("offline");
    expect(other.sessionId).toBeNull();
    // findLiveByBot direto também é filtrado por userId.
    expect(await store.findLiveByBot("user-2", "bot-a")).toBeNull();
    expect((await store.findLiveByBot("user-1", "bot-a"))?.botId).toBe("bot-a");
  });

  it("controle humano é exclusivo POR SESSÃO: assumir o controle de um bot não afeta o outro", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const manager = makeManager(store, fakeProviderFactory(counter));

    const a = await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });
    const b = await manager.reserve({ conversationId: "conv-b", userId: "user-1", botId: "bot-b" });
    expect(a.ok && b.ok).toBe(true);

    const convA = "conv-a";
    const convB = "conv-b";
    const tookA = await manager.takeHumanControl(convA, "user-1");
    expect(tookA.ok).toBe(true);

    // Bot A sob controle humano; bot B segue com o agente.
    expect(await manager.durableControllerState(convA, "user-1")).toBe("human");
    expect(await manager.durableControllerState(convB, "user-1")).toBe("agent");
  });
});

/* ------------------------------------------------------------------ */
/* PERSISTÊNCIA E COTAS                                                */
/* ------------------------------------------------------------------ */

describe("0041 — persistência entre instâncias e cotas sem duplicidade", () => {
  it("a sessão sobrevive ao 'reinício': novo manager com o MESMO store encontra a sessão do bot", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    const before = makeManager(store, fakeProviderFactory(counter));
    const reserved = await before.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });
    expect(reserved.ok).toBe(true);
    const sessionId = reserved.ok ? reserved.session.id : "";

    // "Nova instância" (ex.: reinício/troca de instância Vercel): mesmo store.
    const after = makeManager(store, fakeProviderFactory(counter), "vercel-nova");
    const view = await after.durableViewForBot("user-1", "bot-a");
    expect(view.sessionId).toBe(sessionId);
    expect(view.botId).toBe("bot-a");
    expect(view.conversationId).toBe("conv-a");
    expect(view.channelOwner).toBe("elsewhere");
  });

  it("cota mensal soma as sessões de bots DIFERENTES (sem duplicidade) e bloqueia ao esgotar", async () => {
    const store = new MemorySessionStore({ now: () => NOW });
    const counter = { created: 0 };
    // Orçamento mensal de 12 unidades: duas sessões (5 + 7) esgotam a cota.
    const manager = makeManager(store, fakeProviderFactory(counter, 12));

    const r1 = await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });
    const r2 = await manager.reserve({ conversationId: "conv-b", userId: "user-1", botId: "bot-b" });
    expect(r1.ok && r2.ok).toBe(true);

    // Contabilidade cumulativa GREATEST: renovações repetidas NÃO duplicam.
    const sessionIdA = r1.ok ? r1.session.id : "";
    const sessionIdB = r2.ok ? r2.session.id : "";
    await store.renew(sessionIdA, { unitsUsed: 5 });
    await store.renew(sessionIdA, { unitsUsed: 3 }); // menor → não reduz nem duplica
    await store.renew(sessionIdB, { unitsUsed: 7 });
    const monthly = await store.monthlyUnitsUsed(new Date(NOW).toISOString().slice(0, 7));
    expect(monthly).toBe(12); // 5 + 7 — sem duplicidade entre sessões

    // Cota esgotada bloqueia NOVA sessão (qualquer bot) sem cobrança extra.
    const third = await manager.reserve({ conversationId: "conv-c", userId: "user-1", botId: "bot-c" });
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.reason).toBe("QUOTA_EXHAUSTED");
  });

  it("falha de banco em produção NÃO é sucesso: fail-closed (PERSISTENCE_UNAVAILABLE)", async () => {
    const resilient = new ResilientSessionStore(
      () => {
        throw new Error("DATABASE_URL is not set");
      },
      new MemorySessionStore(),
      false // produção: SEM degradação para memória
    );
    const counter = { created: 0 };
    const manager = makeManager(resilient, fakeProviderFactory(counter));

    const result = await manager.reserve({ conversationId: "conv-a", userId: "user-1", botId: "bot-a" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("PERSISTENCE_UNAVAILABLE");
    expect(counter.created).toBe(0); // nenhum navegador aberto sem control plane
  });
});

/* ------------------------------------------------------------------ */
/* NEON — o gate de concorrência real (SQL + índices parciais únicos)  */
/* ------------------------------------------------------------------ */

/**
 * Simulador mínimo do driver Neon HTTP (mesmo contrato de neonStore.test.ts)
 * focado nas statements da 0041/0042: INSERT com bot_id (gate condicional
 * `FROM agents ... FOR UPDATE`), findLiveByBot e getBotLifecycle.
 */
function makeNeonMock0041(options: { failInsert?: boolean; failSelect?: boolean } = {}) {
  const rows = new Map<string, Record<string, unknown>>();
  const agents = new Map<
    string,
    { user_id: string; is_archived: boolean; status: string; lifecycle_generation: number }
  >();
  const dialect = new PgDialect();
  const LIVE = ["creating", "ready", "reconnecting"];
  const isLive = (row: Record<string, unknown>) => row.closed_at === null && LIVE.includes(String(row.status));
  const seedAgent = (
    botId: string,
    over: { userId?: string; archived?: boolean; status?: string; generation?: number } = {}
  ) => {
    agents.set(botId, {
      user_id: over.userId ?? "user-1",
      is_archived: over.archived ?? false,
      status: over.status ?? "active",
      lifecycle_generation: over.generation ?? 0,
    });
  };

  return {
    rows,
    agents,
    seedAgent,
    db: {
      async execute(query: unknown) {
        const compiled = dialect.sqlToQuery(query as never);
        const text = compiled.sql.replace(/\s+/g, " ").trim();
        const params = compiled.params as unknown[];
        if (text === "SELECT to_regclass('public.computer_sessions') AS reg") {
          return { rows: [{ reg: "computer_sessions" }], rowCount: 1 };
        }
        if (text.startsWith("SELECT is_archived, status, lifecycle_generation")) {
          // 0042 — getBotLifecycle: null (0 linhas) = bot inexistente/alheio.
          const agent = agents.get(String(params[0]));
          if (!agent || agent.user_id !== String(params[1])) return { rows: [], rowCount: 0 };
          return {
            rows: [
              {
                is_archived: agent.is_archived,
                status: agent.status,
                lifecycle_generation: agent.lifecycle_generation,
              },
            ],
            rowCount: 1,
          };
        }
        if (text.startsWith("UPDATE computer_sessions SET status = 'expired'")) {
          const tolerance = Number(params[0]);
          for (const row of rows.values()) {
            if (
              isLive(row) &&
              new Date(String(row.lease_expires_at)).getTime() + tolerance < Date.now()
            ) {
              row.status = "expired";
              row.closed_at = new Date();
            }
          }
          return { rows: [], rowCount: 0, command: "UPDATE" };
        }
        if (text.startsWith("INSERT INTO computer_sessions")) {
          if (options.failInsert) throw new Error("connection refused");
          // 0042 — MESMA semântica do gate real: caminho de bot é
          // INSERT ... SELECT ... FROM agents ... FOR UPDATE (0 linhas = bot
          // inexistente/alheio/arquivado → BOT_ARCHIVED); genérico é
          // INSERT ... VALUES (sem param de bot). Probe PgDialect confirmou:
          // no caminho de bot, bot_id é params[8] (o `a.id` do SELECT não é
          // param); no genérico, params[7] = created.
          const botPath = text.includes("FROM agents");
          const botId = botPath ? (params[8] as string | null) : null;
          const [id, conversationId, userId, provider, lease, seen, month, created] = params as [
            string, string, string, string, Date, Date, string, Date,
          ];
          if (botId !== null) {
            const agent = agents.get(botId);
            const botReservable =
              agent !== undefined &&
              agent.user_id === userId &&
              agent.is_archived === false &&
              agent.status === "active";
            if (!botReservable) return { rows: [], rowCount: 0, command: "INSERT" };
          }
          for (const row of rows.values()) {
            if (!isLive(row)) continue;
            const conflicts =
              botId !== null
                ? row.bot_id !== null && row.bot_id === botId && row.user_id === userId
                : row.bot_id === null;
            if (conflicts) {
              const error = new Error("duplicate key") as Error & { code?: string };
              error.code = "23505";
              throw error;
            }
          }
          const agent = botId !== null ? agents.get(botId) : undefined;
          // 0043 — a geração que autoriza é gravada NO GATE (a.lifecycle_generation).
          const authorizedGeneration = botId !== null && agent ? agent.lifecycle_generation : null;
          rows.set(id, {
            id,
            conversation_id: conversationId,
            user_id: userId,
            status: "creating",
            provider,
            controller: "agent",
            controller_changed_at: null,
            lease_expires_at: lease,
            last_seen_at: seen,
            units_used: 0,
            billing_month: month,
            channel_instance: null,
            channel_expires_at: null,
            human_action_until: null,
            human_action_token: null,
            error: null,
            bot_id: botId,
            authorized_generation: authorizedGeneration,
            created_at: created,
            closed_at: null,
          });
          // Rodada 6/8 — o gate é INSERT ... SELECT ... RETURNING id +
          // authorized_generation: sucesso devolve a linha inserida; 0 linhas =
          // bot não reservável (arquivado/outro dono/inexistente) → BOT_ARCHIVED.
          return { rows: [{ id, authorized_generation: authorizedGeneration }], rowCount: 1, command: "INSERT" };
        }
        if (text === "SELECT * FROM computer_sessions WHERE id = $1 LIMIT 1") {
          const row = rows.get(String(params[0]));
          return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
        }
        if (text.startsWith("SELECT * FROM computer_sessions WHERE user_id = $1 AND bot_id = $2")) {
          if (options.failSelect) throw new Error("connection refused");
          const live = [...rows.values()].filter(
            (row) => row.user_id === String(params[0]) && row.bot_id === String(params[1]) && isLive(row)
          );
          return { rows: live, rowCount: live.length };
        }
        if (text.startsWith("SELECT COALESCE(SUM(units_used), 0) AS used")) {
          let used = 0;
          for (const row of rows.values()) if (row.billing_month === String(params[0])) used += Number(row.units_used ?? 0);
          return { rows: [{ used }], rowCount: 1 };
        }
        if (text.startsWith("UPDATE computer_sessions SET channel_instance = ")) {
          const [instanceId, leaseMs, id] = [params[0], Number(params[1]), String(params[2])];
          const row = rows.get(id);
          if (row && isLive(row)) {
            row.channel_instance = instanceId;
            row.channel_expires_at = new Date(Date.now() + leaseMs);
          }
          return { rows: row && isLive(row) ? [{ id }] : [], rowCount: row && isLive(row) ? 1 : 0, command: "UPDATE" };
        }
        if (text.startsWith("UPDATE computer_sessions SET last_seen_at = GREATEST")) {
          const [, leaseExp, units, status, , id] = params as [unknown, Date | null, number | null, string | null, string | null, string];
          const row = rows.get(id);
          if (!row || !isLive(row)) return { rows: [], rowCount: 0, command: "UPDATE" };
          if (leaseExp) row.lease_expires_at = leaseExp;
          if (units !== null) row.units_used = Math.max(Number(row.units_used), units);
          if (status) row.status = status;
          return { rows: [row], rowCount: 1, command: "UPDATE" };
        }
        if (text.startsWith("UPDATE computer_sessions SET channel_expires_at =")) {
          const id = String(params[1]);
          const row = rows.get(id);
          const ok = Boolean(row && isLive(row) && row.channel_instance === params[2]);
          if (row && ok) row.channel_expires_at = new Date(Date.now() + Number(params[0]));
          return { rows: ok ? [{ id }] : [], rowCount: ok ? 1 : 0, command: "UPDATE" };
        }
        if (text.startsWith("UPDATE computer_sessions SET status =")) {
          const [status, , , id] = params as [string, number, string | null, string];
          const row = rows.get(id);
          if (!row || !isLive(row)) return { rows: [], rowCount: 0, command: "UPDATE" };
          row.status = status;
          row.closed_at = new Date();
          return { rows: [{ id }], rowCount: 1, command: "UPDATE" };
        }
        throw new Error(`[neon-mock-0041] statement não simulado: ${text}`);
      },
    } as unknown as Db,
  };
}

describe("0041 — NeonSessionStore: bot_id no ciclo de vida (SQL real)", () => {
  it("INSERT persiste bot_id e findLiveByBot recupera a sessão do bot pelo par (user, bot)", async () => {
    const mock = makeNeonMock0041();
    mock.seedAgent("bot-a");
    const store = new NeonSessionStore(() => mock.db);

    const reserved = await store.tryReserve({
      sessionId: "cmp-bot-a",
      conversationId: "conv-a",
      userId: "user-1",
      provider: "browserless",
      leaseExpiresAt: Date.now() + 110_000,
      monthlyBudgetUnits: Number.POSITIVE_INFINITY,
      botId: "bot-a",
    });
    expect(reserved).toEqual({ ok: true, authorizedGeneration: 0 });

    const record = await store.get("cmp-bot-a");
    expect(record?.botId).toBe("bot-a");

    const byBot = await store.findLiveByBot("user-1", "bot-a");
    expect(byBot?.id).toBe("cmp-bot-a");
    expect(byBot?.botId).toBe("bot-a");
    expect(await store.findLiveByBot("user-2", "bot-a")).toBeNull();
  });

  it("INSERT de 3 bots distintos do mesmo usuário é aceito (índice por bot)", async () => {
    const mock = makeNeonMock0041();
    for (const botId of ["bot-a", "bot-b", "bot-c"]) mock.seedAgent(botId);
    const store = new NeonSessionStore(() => mock.db);
    for (const botId of ["bot-a", "bot-b", "bot-c"]) {
      const outcome = await store.tryReserve({
        sessionId: `cmp-${botId}`,
        conversationId: `conv-${botId}`,
        userId: "user-1",
        provider: "browserless",
        leaseExpiresAt: Date.now() + 110_000,
        monthlyBudgetUnits: Number.POSITIVE_INFINITY,
        botId,
      });
      expect(outcome).toEqual({ ok: true, authorizedGeneration: 0 });
    }
  });

  it("2ª sessão viva do MESMO bot → 23505 → SESSION_LIMIT (gate do banco)", async () => {
    const mock = makeNeonMock0041();
    mock.seedAgent("bot-a");
    const store = new NeonSessionStore(() => mock.db);
    const input = {
      conversationId: "conv-a",
      userId: "user-1",
      provider: "browserless" as const,
      leaseExpiresAt: Date.now() + 110_000,
      monthlyBudgetUnits: Number.POSITIVE_INFINITY,
      botId: "bot-a",
    };
    expect(await store.tryReserve({ ...input, sessionId: "cmp-1" })).toEqual({ ok: true, authorizedGeneration: 0 });
    expect(await store.tryReserve({ ...input, sessionId: "cmp-2" })).toEqual({ ok: false, reason: "SESSION_LIMIT" });
  });

  it("sessão genérica (bot_id NULL) continua 1 por instalação e independente dos bots", async () => {
    const mock = makeNeonMock0041();
    mock.seedAgent("bot-a");
    const store = new NeonSessionStore(() => mock.db);
    const base = {
      userId: "user-1",
      provider: "browserless" as const,
      leaseExpiresAt: Date.now() + 110_000,
      monthlyBudgetUnits: Number.POSITIVE_INFINITY,
    };
    expect(await store.tryReserve({ ...base, sessionId: "cmp-gen-1", conversationId: "conv-1" })).toEqual({ ok: true, authorizedGeneration: null });
    // Bot reservado normalmente com a genérica viva.
    expect(
      await store.tryReserve({ ...base, sessionId: "cmp-bot", conversationId: "conv-b", botId: "bot-a" })
    ).toEqual({ ok: true, authorizedGeneration: 0 });
    // 2ª genérica → 23505.
    expect(
      await store.tryReserve({ ...base, sessionId: "cmp-gen-2", conversationId: "conv-2" })
    ).toEqual({ ok: false, reason: "SESSION_LIMIT" });
  });

  it("falha de consulta em findLiveByBot PROPAGA (não vira 'sem sessão')", async () => {
    const mock = makeNeonMock0041({ failSelect: true });
    const store = new NeonSessionStore(() => mock.db);
    await expect(store.findLiveByBot("user-1", "bot-a")).rejects.toThrow("connection refused");
  });

  it("ResilientSessionStore em produção PROPAGA PersistenceUnavailableError no reserve por bot", async () => {
    const resilient = new ResilientSessionStore(
      () => {
        throw new Error("DATABASE_URL is not set");
      },
      undefined,
      false
    );
    await expect(
      resilient.tryReserve({
        sessionId: "cmp-x",
        conversationId: "conv-x",
        userId: "user-1",
        provider: "browserless",
        leaseExpiresAt: Date.now() + 110_000,
        monthlyBudgetUnits: Number.POSITIVE_INFINITY,
        botId: "bot-a",
      })
    ).rejects.toBeInstanceOf(PersistenceUnavailableError);
  });
});
