/**
 * /api/bots/[id] — leitura, edição, favorito, arquivamento e exclusão lógica.
 *
 * O ponto central é o isolamento: toda operação passa por `loadOwnedBot`
 * (id + userId + kind="bot") e um bot de outro usuário responde 404 — nunca
 * 403, para não revelar que o recurso existe.
 *
 * 0042 — PROTOCOLO DE CONCORRÊNCIA do ciclo de vida × computador:
 *  - ARQUIVAR = commit CAS (exige estado de origem, +1 em lifecycle_generation
 *    no mesmo UPDATE) → CAPTURA da sessão viva POR ID (pós-commit) →
 *    STRICT CLOSE COM FENCING (geração + id) → REVERT CAS em falha
 *    definitiva (WHERE lifecycle_generation = capturado; 0 linhas = uma
 *    transição concorrente venceu e NÃO é sobrescrita).
 *  - RESTAURAR = CAPTURA do órfão ANTES do commit → commit CAS → strict close
 *    com fencing do órfão capturado → REVERT CAS (volta a arquivado).
 *  - FENCING: uma operação antiga NUNCA fecha a sessão de uma geração mais
 *    recente — se a geração mudou, ela aborta sem fechar nada.
 *  - IDEMPOTÊNCIA: o 2º arquivamento/restauração não repete a transição
 *    (CAS de origem devolve 0 linhas → caminho idempotente com higiene).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  user: { id: "user-1" } as { id: string } | null,
  /** Rastro do protocolo 0042: transições (set:*) × captura × strict close. */
  events: [] as string[],
  /** Sessão viva do bot conforme o control plane (null = nada vivo). */
  liveSessionId: null as string | null,
}));

/** 0042/0043 — métodos do manager usados pelo protocolo da rota. */
const computerSessionsMock = vi.hoisted(() => ({
  botLifecycleFor: vi.fn(),
  liveSessionIdForBot: vi.fn(),
  closeBotSessionByRecord: vi.fn(),
  closeBotSessionFenced: vi.fn(),
}));

vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: computerSessionsMock,
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => state.user,
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: unknown) => (row: Row) => row[col] === val,
  ne: (col: string, val: unknown) => (row: Row) => row[col] !== val,
  and:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.every((pred) => pred(row)),
  or:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.some((pred) => pred(row)),
  // sql`${agents.lifecycleGeneration} + 1` — marcador interpretado pelo mock
  // do banco como incremento da geração no MESMO UPDATE (0042).
  sql: (strings: TemplateStringsArray, ...vals: unknown[]) => ({
    __sql: { strings: [...strings], vals },
  }),
}));

vi.mock("@plutao/db", () => ({
  agents: {
    __table: "agents",
    id: "id",
    userId: "userId",
    kind: "kind",
    name: "name",
    description: "description",
    avatar: "avatar",
    tools: "tools",
    knowledge: "knowledge",
    instructions: "instructions",
    model: "model",
    memoryEnabled: "memoryEnabled",
    welcomeMessage: "welcomeMessage",
    isFavorite: "isFavorite",
    isArchived: "isArchived",
    status: "status",
    lifecycleGeneration: "lifecycleGeneration",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  },
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: (pred: (row: Row) => boolean) => ({
          limit: async (n: number) => state.rows.filter(pred).slice(0, n),
        }),
      }),
    }),
    update: () => ({
      set: (patch: Row) => ({
        where: (pred: (row: Row) => boolean) => ({
          returning: async () => {
            const matches = state.rows.filter(pred);
            for (const row of matches) {
              for (const [key, value] of Object.entries(patch)) {
                if (value !== null && typeof value === "object" && "__sql" in (value as object)) {
                  // Único uso na rota: lifecycleGeneration = lifecycleGeneration + 1.
                  if (key === "lifecycleGeneration") {
                    row.lifecycleGeneration = (Number(row.lifecycleGeneration) || 0) + 1;
                  }
                } else {
                  row[key] = value;
                }
              }
              // Rastro do protocolo: TODA mutação com isArchived booleano é
              // uma transição (commit ou revert CAS) — a ordem relativa à
              // captura e ao strict close é o que os testes provam.
              if (typeof patch.isArchived === "boolean") {
                state.events.push(patch.isArchived ? "set:archived" : "set:active");
              }
            }
            return matches;
          },
        }),
      }),
    }),
  }),
}));

import { DELETE, GET, PATCH } from "../route";

function botRow(over: Row = {}): Row {
  return {
    id: "bot-1",
    userId: "user-1",
    kind: "bot",
    name: "Atlas",
    description: "Mentor de produto",
    avatar: "🧭",
    instructions: "Seja direto.",
    tools: ["note"],
    knowledge: [],
    model: null,
    memoryEnabled: true,
    welcomeMessage: null,
    isFavorite: false,
    isArchived: false,
    status: "active",
    lifecycleGeneration: 0,
    createdAt: new Date("2026-11-01T00:00:00Z"),
    updatedAt: new Date("2026-11-01T00:00:00Z"),
    ...over,
  };
}

const params = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

function req(method: string, body?: unknown) {
  return new Request("http://localhost/api/bots/bot-1", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }) as never;
}

beforeEach(() => {
  state.rows = [botRow()];
  state.user = { id: "user-1" };
  state.events = [];
  state.liveSessionId = null;
  vi.clearAllMocks();

  computerSessionsMock.liveSessionIdForBot.mockImplementation(async (userId: string, botId: string) => {
    state.events.push("capture");
    if (userId !== "user-1" || botId !== "bot-1") return null;
    return state.liveSessionId;
  });

  computerSessionsMock.botLifecycleFor.mockImplementation(async (userId: string, botId: string) => {
    const row = state.rows.find((r) => r.id === botId && r.userId === userId);
    if (!row) return null;
    return {
      archived: Boolean(row.isArchived),
      status: String(row.status),
      generation: Number(row.lifecycleGeneration ?? 0),
    };
  });

  computerSessionsMock.closeBotSessionByRecord.mockImplementation(
    async (_userId: string, botId: string, sessionId: string) => {
      state.events.push("strict-close");
      return Boolean(sessionId) && botId === "bot-1";
    }
  );

  // 0043 — FENCING ATÔMICO (rodada 8): a geração é verificada NO MESMO
  // "statement" (mesma chamada) da escrita durável do fechamento — sem
  // consulta separada de geração.
  computerSessionsMock.closeBotSessionFenced.mockImplementation(
    async (userId: string, botId: string, sessionId: string, expectedGeneration: number) => {
      state.events.push("strict-close");
      const row = state.rows.find((r) => r.id === botId && r.userId === userId);
      if (!row) return "already_closed";
      if (Number(row.lifecycleGeneration ?? 0) !== expectedGeneration) return "fencing_refused";
      return sessionId && botId === "bot-1" ? "closed" : "already_closed";
    }
  );
});

describe("0042 — arquivar: commit CAS → captura por id → strict close com fencing", () => {
  it("ARQUIVAR: commit → captura PÓS-commit (inclui sessão da janela de corrida) → strict close por id", async () => {
    state.liveSessionId = "sess-janela"; // reserva que passou antes do commit
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    // Ordem do protocolo: commit CAS primeiro (a partir daí o gate FOR UPDATE
    // recusa novas reservas), captura por id DEPOIS, strict close por fim.
    expect(state.events).toEqual(["set:archived", "capture", "strict-close"]);
    expect(computerSessionsMock.liveSessionIdForBot).toHaveBeenCalledWith("user-1", "bot-1");
    // FENCING POR ID: só a sessão capturada é fechada (ownership dupla).
    expect(computerSessionsMock.closeBotSessionFenced).toHaveBeenCalledWith("user-1", "bot-1", "sess-janela", 1);
    const body = (await res.json()) as { archived?: boolean };
    expect(body.archived).toBe(true);
    // A geração avançou exatamente 1 (uma transição legítima).
    expect(state.rows.find((r) => r.id === "bot-1")?.lifecycleGeneration).toBe(1);
  });

  it("ARQUIVAR sem sessão viva: captura null → nenhum close é tentado", async () => {
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    expect(state.events).toEqual(["set:archived", "capture"]);
    expect(computerSessionsMock.closeBotSessionFenced).not.toHaveBeenCalled();
  });

  it("não arquiva bot de outro usuário (404) e NUNCA toca o control plane", async () => {
    const res = await DELETE(req("DELETE"), params("bot-alien"));
    expect(res.status).toBe(404);
    expect(computerSessionsMock.liveSessionIdForBot).not.toHaveBeenCalled();
    expect(computerSessionsMock.closeBotSessionFenced).not.toHaveBeenCalled();
    expect(state.events).toEqual([]);
  });

  it("FAIL-CLOSED: falha do control plane REVERTE via CAS de geração (503) e o bot volta a ATIVO", async () => {
    state.liveSessionId = "sess-1";
    computerSessionsMock.closeBotSessionFenced.mockImplementation(async () => {
      state.events.push("strict-close");
      throw new Error("control plane off");
    });
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code?: string; archived?: boolean };
    expect(body.code).toBe("COMPUTER_CONTROL_PLANE_UNAVAILABLE");
    expect(body.archived).toBeUndefined();
    // Protocolo completo: commit → 3 tentativas (todas falharam) → REVERT CAS.
    expect(state.events).toEqual([
      "set:archived",
      "capture",
      "strict-close",
      "strict-close",
      "strict-close",
      "set:active",
    ]);
    const row = state.rows.find((r) => r.id === "bot-1") as Row;
    expect(row.isArchived).toBe(false);
    expect(row.status).toBe("active");
    // Commit + revert: duas transições registradas na geração.
    expect(row.lifecycleGeneration).toBe(2);
  });

  it("REVERT CAS de 0 linhas: transição concorrente venceu e NÃO é sobrescrita (503 sem estado contraditório)", async () => {
    state.liveSessionId = "sess-1";
    let closeCalls = 0;
    computerSessionsMock.closeBotSessionFenced.mockImplementation(async () => {
      closeCalls += 1;
      state.events.push("strict-close");
      if (closeCalls === 3) {
        // RESTAURAR concorrente comita durante os retries da operação antiga:
        // +1 na geração e bot volta a ativo POR CONTA DELA.
        const row = state.rows.find((r) => r.id === "bot-1") as Row;
        row.isArchived = false;
        row.status = "active";
        row.lifecycleGeneration = Number(row.lifecycleGeneration) + 1;
        row.name = "Concorrente";
      }
      throw new Error("control plane off");
    });
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(503);
    // O revert da operação antiga (geração 1) NÃO aplica: a geração atual é 2.
    // Nenhum "set:active" extra após os 3 strict-closes.
    expect(state.events).toEqual([
      "set:archived",
      "capture",
      "strict-close",
      "strict-close",
      "strict-close",
    ]);
    const row = state.rows.find((r) => r.id === "bot-1") as Row;
    expect(row.lifecycleGeneration).toBe(2); // só a transição concorrente
    expect(row.isArchived).toBe(false);
    expect(row.name).toBe("Concorrente"); // dado legítimo da vencedora intacto
  });

  it("falha transitória é RECUPERADA: retries até fechar, e o arquivamento prossegue", async () => {
    state.liveSessionId = "sess-1";
    let calls = 0;
    computerSessionsMock.closeBotSessionFenced.mockImplementation(async () => {
      calls += 1;
      state.events.push("strict-close");
      if (calls < 3) throw new Error("control plane instável");
      return "closed";
    });
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    expect(calls).toBe(3);
    const body = (await res.json()) as { archived?: boolean };
    expect(body.archived).toBe(true);
  });

  it("IDEMPOTÊNCIA: 2º arquivamento não repete a transição nem tenta fechar sessão", async () => {
    const first = await DELETE(req("DELETE"), params("bot-1"));
    expect(first.status).toBe(200);
    state.events = [];

    const second = await DELETE(req("DELETE"), params("bot-1"));
    expect(second.status).toBe(200);
    // Caminho idempotente: CAS de origem devolve 0 linhas → SEM nova
    // transição; higiene idempotente (captura null → nada a fechar).
    expect(state.events).toEqual(["capture"]);
    expect(computerSessionsMock.closeBotSessionFenced).not.toHaveBeenCalled();
    expect(state.rows.find((r) => r.id === "bot-1")?.lifecycleGeneration).toBe(1);
  });

  it("FENCING ATÔMICO (0043): geração mudou → o statement único RECUSA (`fencing_refused`) e a operação antiga ABORTA sem fechar geração alheia", async () => {
    state.liveSessionId = "sess-janela";
    // Uma RESTAURAÇÃO concorrente comita antes do statement de fechamento:
    // a geração atual (2) difere da capturada (1) — o fence atômico recusa.
    computerSessionsMock.closeBotSessionFenced.mockImplementationOnce(
      async (userId: string, botId: string, sessionId: string, expectedGeneration: number) => {
        state.events.push("strict-close");
        expect(expectedGeneration).toBe(1); // geração capturada no commit CAS
        const row = state.rows.find((r) => r.id === "bot-1") as Row;
        row.isArchived = false;
        row.status = "active";
        row.lifecycleGeneration = 2; // restauração concorrente venceu
        return "fencing_refused";
      }
    );
    const res = await DELETE(req("DELETE"), params("bot-1"));
    // A operação antiga não é dona da higiene: aborta SEM fechar nada e SEM
    // reverter o estado da transição concorrente.
    expect(res.status).toBe(200);
    expect(state.events).toEqual(["set:archived", "capture", "strict-close"]);
    // Nenhum revert: a transição concorrente (geração 2) permanece dona.
    expect(state.rows.find((r) => r.id === "bot-1")?.lifecycleGeneration).toBe(2);
    expect(state.rows.find((r) => r.id === "bot-1")?.isArchived).toBe(false);
  });

  it("ALREADY_CLOSED: fechamento idempotente — registro já encerrado é sucesso, sem revert", async () => {
    state.liveSessionId = "sess-1";
    computerSessionsMock.closeBotSessionFenced.mockImplementationOnce(async () => {
      state.events.push("strict-close");
      return "already_closed";
    });
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { archived?: boolean };
    expect(body.archived).toBe(true);
    expect(state.rows.find((r) => r.id === "bot-1")?.isArchived).toBe(true);
  });

  it("arquivar um bot NÃO afeta os computadores dos demais (isolation)", async () => {
    state.rows.push(botRow({ id: "bot-2", name: "Outro" }));
    state.liveSessionId = "sess-1";
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    // Captura e close chamados APENAS para o bot arquivado.
    expect(computerSessionsMock.liveSessionIdForBot).toHaveBeenCalledTimes(1);
    expect(computerSessionsMock.liveSessionIdForBot).toHaveBeenCalledWith("user-1", "bot-1");
    expect(computerSessionsMock.closeBotSessionFenced).toHaveBeenCalledTimes(1);
    expect(computerSessionsMock.closeBotSessionFenced).toHaveBeenCalledWith("user-1", "bot-1", "sess-1", 1);
    expect(state.rows.find((r) => r.id === "bot-2")?.isArchived).toBe(false);
    expect(state.rows.find((r) => r.id === "bot-2")?.lifecycleGeneration).toBe(0);
  });
});

describe("0042 — restaurar: captura ANTES do commit → commit CAS → strict close com fencing", () => {
  it("RESTAURAR captura o órfão ANTES do commit — reservas pós-commit nunca são fechadas", async () => {
    state.rows[0].isArchived = true;
    state.rows[0].status = "archived";
    state.liveSessionId = "sess-orfa";
    const res = await PATCH(req("PATCH", { isArchived: false }), params("bot-1"));
    expect(res.status).toBe(200);
    // CAPTURA ANTES do commit: uma reserva criada DEPOIS do commit (nova
    // geração legítima) teria outro id e nunca entra na captura.
    expect(state.events).toEqual(["capture", "set:active", "strict-close"]);
    expect(computerSessionsMock.closeBotSessionFenced).toHaveBeenCalledWith("user-1", "bot-1", "sess-orfa", 1);
    const body = (await res.json()) as { bot?: { isArchived?: boolean } };
    expect(body.bot?.isArchived).toBe(false);
  });

  it("restaurar com control plane falho na CAPTURA é RECUSADO (503) SEM commit — bot permanece arquivado", async () => {
    state.rows[0].isArchived = true;
    state.rows[0].status = "archived";
    computerSessionsMock.liveSessionIdForBot.mockRejectedValue(new Error("control plane off"));
    const res = await PATCH(req("PATCH", { isArchived: false }), params("bot-1"));
    expect(res.status).toBe(503);
    // Fail-closed ANTES de alterar o bot: nenhum commit, nenhum revert.
    expect(state.events).toEqual([]);
    const row = state.rows.find((r) => r.id === "bot-1") as Row;
    expect(row.isArchived).toBe(true);
    expect(row.lifecycleGeneration).toBe(0);
  });

  it("restaurar: strict close falho → REVERT CAS devolve o bot a ARQUIVADO (503)", async () => {
    state.rows[0].isArchived = true;
    state.rows[0].status = "archived";
    state.liveSessionId = "sess-orfa";
    computerSessionsMock.closeBotSessionFenced.mockImplementation(async () => {
      state.events.push("strict-close");
      throw new Error("control plane off");
    });
    const res = await PATCH(req("PATCH", { isArchived: false }), params("bot-1"));
    expect(res.status).toBe(503);
    expect(state.events).toEqual([
      "capture",
      "set:active",
      "strict-close",
      "strict-close",
      "strict-close",
      "set:archived",
    ]);
    const row = state.rows.find((r) => r.id === "bot-1") as Row;
    expect(row.isArchived).toBe(true);
    expect(row.status).toBe("archived");
    expect(row.lifecycleGeneration).toBe(2); // commit + revert
  });

  it("IDEMPOTÊNCIA da restauração: 2º restore não repete a transição", async () => {
    state.rows[0].isArchived = true;
    state.rows[0].status = "archived";
    const first = await PATCH(req("PATCH", { isArchived: false }), params("bot-1"));
    expect(first.status).toBe(200);
    state.events = [];
    state.liveSessionId = null;

    const second = await PATCH(req("PATCH", { isArchived: false }), params("bot-1"));
    expect(second.status).toBe(200);
    expect(state.events).toEqual(["capture"]);
    expect(computerSessionsMock.closeBotSessionFenced).not.toHaveBeenCalled();
    expect(state.rows.find((r) => r.id === "bot-1")?.lifecycleGeneration).toBe(1);
  });

  it("PATCH isArchived:true segue o MESMO protocolo de arquivamento (commit → captura → close)", async () => {
    state.liveSessionId = "sess-1";
    const res = await PATCH(req("PATCH", { isArchived: true }), params("bot-1"));
    expect(res.status).toBe(200);
    expect(state.events).toEqual(["set:archived", "capture", "strict-close"]);
    expect(computerSessionsMock.closeBotSessionFenced).toHaveBeenCalledWith("user-1", "bot-1", "sess-1", 1);
  });

  it("via status:'archived' também exige o control plane (fail-closed com revert CAS)", async () => {
    state.liveSessionId = "sess-1";
    computerSessionsMock.closeBotSessionFenced.mockImplementation(async () => {
      state.events.push("strict-close");
      throw new Error("control plane off");
    });
    const res = await PATCH(req("PATCH", { status: "archived" }), params("bot-1"));
    expect(res.status).toBe(503);
    expect(state.events).toEqual([
      "set:archived",
      "capture",
      "strict-close",
      "strict-close",
      "strict-close",
      "set:active",
    ]);
    expect(state.rows.find((r) => r.id === "bot-1")?.isArchived).toBe(false);
  });

  it("RECUPERAÇÃO de transição interrompida: tentativa falha (revert) e a seguinte converge", async () => {
    state.liveSessionId = "sess-1";
    let calls = 0;
    computerSessionsMock.closeBotSessionFenced.mockImplementation(async () => {
      state.events.push("strict-close");
      calls += 1;
      // Esgota os 3 retries da 1ª requisição; as chamadas seguintes (2ª
      // requisição) já encontram o control plane saudável.
      if (calls <= 3) throw new Error("control plane fora (1ª requisição)");
      return "closed";
    });

    // 1ª requisição: 503, arquivamento revertido — nada bloqueado.
    const first = await DELETE(req("DELETE"), params("bot-1"));
    expect(first.status).toBe(503);
    expect((state.rows.find((r) => r.id === "bot-1") as Row).isArchived).toBe(false);

    // 2ª requisição (idempotente/auto-cura): arquivamento completo.
    const second = await DELETE(req("DELETE"), params("bot-1"));
    expect(second.status).toBe(200);
    expect(state.rows.find((r) => r.id === "bot-1")?.isArchived).toBe(true);
  });
});

describe("GET /api/bots/[id]", () => {
  it("responde 401 sem sessão", async () => {
    state.user = null;
    expect((await GET(req("GET"), params("bot-1"))).status).toBe(401);
  });

  it("devolve o bot do dono com tools/knowledge normalizados", async () => {
    state.rows = [botRow({ tools: ["note", "github", "id-invalido"] })];
    const res = await GET(req("GET"), params("bot-1"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.bot.id).toBe("bot-1");
    expect(json.bot.tools).toEqual(["note", "github"]);
  });

  it("responde 404 para bot de outro usuário e para o agente principal", async () => {
    state.rows = [botRow({ userId: "user-2" })];
    expect((await GET(req("GET"), params("bot-1"))).status).toBe(404);

    state.rows = [botRow({ kind: "primary", name: "Nix" })];
    expect((await GET(req("GET"), params("bot-1"))).status).toBe(404);
  });

  it("arquivado continua acessível para restauração", async () => {
    state.rows = [botRow({ isArchived: true, status: "archived" })];
    expect((await GET(req("GET"), params("bot-1"))).status).toBe(200);
  });
});

describe("PATCH /api/bots/[id]", () => {
  it("atualiza só os campos enviados", async () => {
    const res = await PATCH(req("PATCH", { name: "Atlas 2", memoryEnabled: false }), params("bot-1"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.bot.name).toBe("Atlas 2");
    expect(json.bot.memoryEnabled).toBe(false);
    expect(json.bot.instructions).toBe("Seja direto.");
  });

  it("favoritar é ação isolada e não exige os demais campos", async () => {
    const res = await PATCH(req("PATCH", { isFavorite: true }), params("bot-1"));
    expect(res.status).toBe(200);
    expect((await res.json()).bot.isFavorite).toBe(true);
  });

  it("status 'archived' mantém isArchived coerente", async () => {
    const res = await PATCH(req("PATCH", { status: "archived" }), params("bot-1"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.bot).toMatchObject({ status: "archived", isArchived: true });
  });

  it("recusa payload inválido", async () => {
    const badTool = await PATCH(req("PATCH", { tools: ["rm"] }), params("bot-1"));
    expect(badTool.status).toBe(400);

    const empty = await PATCH(req("PATCH", { desconhecido: 1 }), params("bot-1"));
    expect(empty.status).toBe(400);
  });

  it("não altera bot de outro usuário (404) e mantém os dados intactos", async () => {
    state.rows = [botRow({ userId: "user-2", name: "Alheio" })];
    const res = await PATCH(req("PATCH", { name: "hack" }), params("bot-1"));
    expect(res.status).toBe(404);
    expect(state.rows[0].name).toBe("Alheio");
  });
});

describe("DELETE /api/bots/[id]", () => {
  it("arquiva logicamente sem apagar a linha", async () => {
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.archived).toBe(true);
    expect(json.bot).toMatchObject({ isArchived: true, status: "archived" });
    expect(state.rows).toHaveLength(1);
  });

  it("não arquiva bot de outro usuário (404)", async () => {
    state.rows = [botRow({ userId: "user-2" })];
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(404);
    expect(state.rows[0].isArchived).toBe(false);
  });
});
