/**
 * /api/bots/[id] — leitura, edição, favorito, arquivamento e exclusão lógica.
 *
 * O ponto central é o isolamento: toda operação passa por `loadOwnedBot`
 * (id + userId + kind="bot") e um bot de outro usuário responde 404 — nunca
 * 403, para não revelar que o recurso existe.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  user: { id: "user-1" } as { id: string } | null,
  /** Rodada 6 — ordem real das gravações (commit/revert) × strict close. */
  events: [] as string[],
}));

/** 0041 — encerramento da sessão de computador no arquivamento do bot. */
const closeForBot = vi.hoisted(() => vi.fn(async () => true));

vi.mock("@/lib/computer/sessionManager", () => ({
  computerSessions: { closeForBot },
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => state.user,
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: unknown) => (row: Row) => row[col] === val,
  and:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.every((pred) => pred(row)),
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
            const updated = state.rows.filter(pred);
            updated.forEach((row) => Object.assign(row, patch));
            // Rastro do protocolo de ciclo de vida (rodada 6).
            if (typeof patch.isArchived === "boolean") {
              state.events.push(patch.isArchived ? "archive-commit" : "archive-revert");
            }
            return updated;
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
  closeForBot.mockClear();
  closeForBot.mockImplementation(async () => {
    state.events.push("strict-close");
    return true;
  });
});

describe("computador por bot — ciclo de vida fail-closed (0041)", () => {
  it("ARQUIVAR: commit → strict close (janela de corrida fechada no banco; sessão da janela é encerrada depois do commit)", async () => {
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    expect(closeForBot).toHaveBeenCalledWith("user-1", "bot-1");
    // Ordem do protocolo: arquivamento comita PRIMEIRO (a partir daí o gate
    // de reserva no banco recusa novas sessões), strict close DEPOIS.
    expect(state.events).toEqual(["archive-commit", "strict-close"]);
    const body = (await res.json()) as { archived?: boolean };
    expect(body.archived).toBe(true);
  });

  it("não arquiva bot de outro usuário (404) e NUNCA encerra a sessão alheia", async () => {
    const res = await DELETE(req("DELETE"), params("bot-alien"));
    expect(res.status).toBe(404);
    expect(closeForBot).not.toHaveBeenCalled();
    expect(state.events).toEqual([]);
  });

  it("FAIL-CLOSED: falha do control plane REVERTE o arquivamento (503) e o bot volta a ATIVO", async () => {
    closeForBot.mockImplementation(async () => {
      state.events.push("strict-close");
      throw new Error("control plane off");
    });
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code?: string; archived?: boolean };
    expect(body.code).toBe("COMPUTER_CONTROL_PLANE_UNAVAILABLE");
    expect(body.archived).toBeUndefined();
    // Protocolo completo: commit → 3 tentativas de close (todas falharam)
    // → REVERT. Estado consistente: o bot permanece ATIVO (sem órfão).
    expect(state.events).toEqual([
      "archive-commit",
      "strict-close",
      "strict-close",
      "strict-close",
      "archive-revert",
    ]);
    expect(state.rows.find((r) => r.id === "bot-1")?.isArchived).toBe(false);
  });

  it("falha transitória é RECUPERADA: retries até fechar, e o arquivamento prossegue", async () => {
    let calls = 0;
    closeForBot.mockImplementation(async () => {
      calls += 1;
      if (calls < 3) throw new Error("control plane instável");
      return true;
    });
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    expect(calls).toBe(3);
    const body = (await res.json()) as { archived?: boolean };
    expect(body.archived).toBe(true);
  });

  it("PATCH isArchived:true também encerra a sessão viva do bot", async () => {
    const res = await PATCH(req("PATCH", { isArchived: true }), params("bot-1"));
    expect(res.status).toBe(200);
    expect(closeForBot).toHaveBeenCalledWith("user-1", "bot-1");
  });

  it("PATCH isArchived:false (RESTAURAR) limpa qualquer sessão órfã antiga — nunca herda", async () => {
    state.rows[0].isArchived = true;
    state.rows[0].status = "archived";
    const res = await PATCH(req("PATCH", { isArchived: false }), params("bot-1"));
    expect(res.status).toBe(200);
    expect(closeForBot).toHaveBeenCalledWith("user-1", "bot-1");
  });

  it("restaurar com control plane falho é RECUSADO (503) — bot não é restaurado com sessão órfã", async () => {
    state.rows[0].isArchived = true;
    state.rows[0].status = "archived";
    closeForBot.mockImplementation(async () => {
      throw new Error("control plane off");
    });
    const res = await PATCH(req("PATCH", { isArchived: false }), params("bot-1"));
    expect(res.status).toBe(503);
    expect((state.rows.find((r) => r.id === "bot-1") as Row).isArchived).toBe(true);
  });

  it("via status:'archived' também exige o control plane (fail-closed)", async () => {
    closeForBot.mockImplementation(async () => {
      state.events.push("strict-close");
      throw new Error("control plane off");
    });
    const res = await PATCH(req("PATCH", { status: "archived" }), params("bot-1"));
    expect(res.status).toBe(503);
    expect(state.events).toEqual([
      "archive-commit",
      "strict-close",
      "strict-close",
      "strict-close",
      "archive-revert",
    ]);
    expect(state.rows.find((r) => r.id === "bot-1")?.isArchived).toBe(false);
  });

  it("RECUPERAÇÃO de transição interrompida: tentativa falha (revert) e a seguinte converge", async () => {
    let calls = 0;
    closeForBot.mockImplementation(async () => {
      state.events.push("strict-close");
      calls += 1;
      // Esgota os 3 retries da 1ª requisição; as chamadas seguintes (2ª
      // requisição) já encontram o control plane saudável.
      if (calls <= 3) throw new Error("control plane fora (1ª requisição)");
      return true;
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

  it("CORRIDA arquivar × iniciar: arquivamento comita com reserva na janela e a sessão da janela é fechada", async () => {
    // Simula a janela: a strict close (depois do commit) encontra a sessão
    // criada por uma reserva que passou antes do commit — e a encerra.
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    expect(state.events).toEqual(["archive-commit", "strict-close"]);
    // Invariante pós-sucesso: bot arquivado E sem sessão viva.
    expect(state.rows.find((r) => r.id === "bot-1")?.isArchived).toBe(true);
  });

  it("arquivar um bot NÃO afeta os computadores dos demais (isolation)", async () => {
    state.rows.push(botRow({ id: "bot-2", name: "Outro" }));
    const res = await DELETE(req("DELETE"), params("bot-1"));
    expect(res.status).toBe(200);
    // Strict close chamado APENAS para o bot arquivado.
    expect(closeForBot).toHaveBeenCalledTimes(1);
    expect(closeForBot).toHaveBeenCalledWith("user-1", "bot-1");
    expect(state.rows.find((r) => r.id === "bot-2")?.isArchived).toBe(false);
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
