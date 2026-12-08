import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbState, wakeMock } = vi.hoisted(() => ({
  dbState: {
    // Fila de respostas de getActiveChatBuildJob (select ... limit 1):
    // cada chamada consome a próxima entrada; sem entrada, retorna [].
    activeSequence: [] as Array<Array<{ id: string }>>,
    // Linhas devolvidas pelo insert ... returning().
    insertedRows: [] as Array<{ id: string }>,
    // Patches passados para update().set(...) — inclui o marcador de falha do wake.
    updatePatches: [] as Array<Record<string, unknown>>,
  },
  wakeMock: vi.fn(async (_reason: string) => "published" as const),
}));

vi.mock("@/lib/db", () => {
  const selectChain: Record<string, unknown> = {};
  selectChain.select = vi.fn(() => selectChain);
  selectChain.from = vi.fn(() => selectChain);
  selectChain.where = vi.fn(() => selectChain);
  selectChain.orderBy = vi.fn(() => selectChain);
  selectChain.limit = vi.fn(() => Promise.resolve(dbState.activeSequence.shift() ?? []));
  const insertChain: Record<string, unknown> = {};
  insertChain.values = vi.fn(() => insertChain);
  insertChain.onConflictDoNothing = vi.fn(() => insertChain);
  insertChain.returning = vi.fn(() => Promise.resolve(dbState.insertedRows));
  const updateChain: Record<string, unknown> = {};
  updateChain.set = vi.fn((patch: Record<string, unknown>) => {
    dbState.updatePatches.push(patch);
    return updateChain;
  });
  updateChain.where = vi.fn(() => updateChain);
  updateChain.returning = vi.fn(() => Promise.resolve([]));
  const mockDb = {
    ...selectChain,
    insert: vi.fn(() => insertChain),
    update: vi.fn(() => updateChain),
  };
  return { getDb: () => mockDb };
});

vi.mock("@/lib/runtime/workerQueue", () => ({
  publishRuntimeWorkerWake: wakeMock,
}));

import { enqueueChatBuildJob } from "../buildJobs";

const OPTS = {
  userId: "user-1",
  conversationId: "conv-1",
  gateId: "gate-1",
  plan: null,
  userText: "crie uma página de teste",
};

beforeEach(() => {
  vi.clearAllMocks();
  dbState.activeSequence = [];
  dbState.insertedRows = [];
  dbState.updatePatches = [];
  // clearAllMocks não restaura implementações: cada teste que muda o
  // retorno do wake precisa ser desfeito aqui.
  wakeMock.mockResolvedValue("published" as never);
});

describe("enqueueChatBuildJob publica o wake do worker", () => {
  it("publica mission_enqueued quando insere um job novo", async () => {
    dbState.activeSequence = [[]];
    dbState.insertedRows = [{ id: "job-novo" }];

    const result = await enqueueChatBuildJob(OPTS);

    expect(result.job.id).toBe("job-novo");
    expect(result.created).toBe(true);
    expect(wakeMock).toHaveBeenCalledOnce();
    expect(wakeMock).toHaveBeenCalledWith("mission_enqueued");
  });

  it("não publica wake quando já existe job ativo (idempotência)", async () => {
    dbState.activeSequence = [[{ id: "job-existente" }]];

    const result = await enqueueChatBuildJob(OPTS);

    expect(result.job.id).toBe("job-existente");
    expect(result.created).toBe(false);
    expect(wakeMock).not.toHaveBeenCalled();
  });

  it("não publica wake quando o insert sofre conflito e o job é recuperado", async () => {
    // 1ª leitura: nenhum job ativo; onConflictDoNothing: returning() vazio;
    // 2ª leitura (fallback): encontra o job que o enqueue concorrente
    // inseriu — é ele quem publica o wake.
    dbState.activeSequence = [[], [{ id: "job-concorrente" }]];
    dbState.insertedRows = [];

    const result = await enqueueChatBuildJob(OPTS);

    expect(result.job.id).toBe("job-concorrente");
    expect(result.created).toBe(true);
    expect(wakeMock).not.toHaveBeenCalled();
  });

  it("o enqueue continua válido quando o wake está desabilitado", async () => {
    wakeMock.mockResolvedValue("disabled" as never);
    dbState.activeSequence = [[]];
    dbState.insertedRows = [{ id: "job-novo" }];

    const result = await enqueueChatBuildJob(OPTS);

    expect(result.job.id).toBe("job-novo");
    expect(result.created).toBe(true);
    expect(wakeMock).toHaveBeenCalledWith("mission_enqueued");
  });

  it("grava WAKE_PUBLISH_FAILED em lastError quando o publish falha", async () => {
    wakeMock.mockResolvedValue("failed" as never);
    dbState.activeSequence = [[]];
    dbState.insertedRows = [{ id: "job-novo" }];

    const result = await enqueueChatBuildJob(OPTS);

    expect(result.job.id).toBe("job-novo");
    expect(result.created).toBe(true);
    expect(dbState.updatePatches).toContainEqual({ lastError: "WAKE_PUBLISH_FAILED" });
  });

  it("não marca lastError quando o publish funciona", async () => {
    dbState.activeSequence = [[]];
    dbState.insertedRows = [{ id: "job-novo" }];

    await enqueueChatBuildJob(OPTS);

    expect(dbState.updatePatches).toEqual([]);
  });
});
