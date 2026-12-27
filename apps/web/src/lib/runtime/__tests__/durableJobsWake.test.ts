import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbState, queueExecutionMock, wakeMock } = vi.hoisted(() => ({
  dbState: {
    // Linhas devolvidas por select ... limit(1) na busca de job existente.
    existingRows: [] as Array<{ id: string; status: string }>,
    // Linhas devolvidas pelo insert ... returning().
    insertedRows: [] as Array<{ id: string; status: string }>,
    // Linhas devolvidas pelo update ... returning() (requeue).
    requeuedRows: [] as Array<{ id: string; status: string }>,
    // Patches passados para update().set(...) — inclui o marcador de falha do wake.
    updatePatches: [] as Array<Record<string, unknown>>,
    // Fila opcional de resultados de select (cenários de corrida com releitura).
    selectQueue: [] as Array<Array<{ id: string; status: string }>>,
  },
  queueExecutionMock: vi.fn(async () => ({
    execution: { id: "exec-1" },
    created: true as const,
  })),
  wakeMock: vi.fn(async (_reason: string) => "published" as const),
}));

vi.mock("@/lib/db", () => {
  const selectChain: Record<string, unknown> = {};
  selectChain.select = vi.fn(() => selectChain);
  selectChain.from = vi.fn(() => selectChain);
  selectChain.where = vi.fn(() => selectChain);
  selectChain.limit = vi.fn(() =>
    Promise.resolve(dbState.selectQueue.length > 0 ? dbState.selectQueue.shift() : dbState.existingRows)
  );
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
  updateChain.returning = vi.fn(() => Promise.resolve(dbState.requeuedRows));
  const mockDb = {
    ...selectChain,
    insert: vi.fn(() => insertChain),
    update: vi.fn(() => updateChain),
  };
  return { getDb: () => mockDb };
});

vi.mock("@/lib/runtime/service", () => ({
  queueExecution: queueExecutionMock,
}));

vi.mock("@/lib/runtime/workerQueue", () => ({
  publishRuntimeWorkerWake: wakeMock,
}));

import { enqueueMissionExecutionJob } from "../durableJobs";

const OPTS = { missionId: "mission-1", userId: "user-1" };

beforeEach(() => {
  vi.clearAllMocks();
  dbState.existingRows = [];
  dbState.insertedRows = [];
  dbState.requeuedRows = [];
  dbState.updatePatches = [];
  dbState.selectQueue = [];
  wakeMock.mockResolvedValue("published" as never);
  queueExecutionMock.mockResolvedValue({
    execution: { id: "exec-1" },
    created: true as const,
  });
});

describe("enqueueMissionExecutionJob publica o wake do worker", () => {
  it("publica mission_enqueued quando insere um job novo (caminho do chat)", async () => {
    dbState.existingRows = [];
    dbState.insertedRows = [{ id: "job-novo", status: "PENDING" }];

    const result = await enqueueMissionExecutionJob(OPTS);

    expect(result.job.id).toBe("job-novo");
    expect(result.created).toBe(true);
    expect(wakeMock).toHaveBeenCalledOnce();
    expect(wakeMock).toHaveBeenCalledWith("mission_enqueued");
  });

  it("não publica wake quando já existe job ativo (RUNNING)", async () => {
    dbState.existingRows = [{ id: "job-existente", status: "RUNNING" }];

    const result = await enqueueMissionExecutionJob(OPTS);

    expect(result.job.id).toBe("job-existente");
    expect(result.created).toBe(false);
    expect(wakeMock).not.toHaveBeenCalled();
  });

  it("publica wake quando reenfileira um job PENDING existente", async () => {
    dbState.existingRows = [{ id: "job-pendente", status: "PENDING" }];
    dbState.requeuedRows = [{ id: "job-pendente", status: "PENDING" }];

    const result = await enqueueMissionExecutionJob(OPTS);

    expect(result.job.id).toBe("job-pendente");
    expect(result.created).toBe(false);
    expect(wakeMock).toHaveBeenCalledOnce();
    expect(wakeMock).toHaveBeenCalledWith("mission_enqueued");
  });

  it("grava WAKE_PUBLISH_FAILED em lastError quando o publish falha", async () => {
    wakeMock.mockResolvedValue("failed" as never);
    dbState.existingRows = [];
    dbState.insertedRows = [{ id: "job-novo", status: "PENDING" }];

    const result = await enqueueMissionExecutionJob(OPTS);

    expect(result.job.id).toBe("job-novo");
    expect(dbState.updatePatches).toContainEqual({ lastError: "WAKE_PUBLISH_FAILED" });
  });

  it("requeue que perde a corrida para um claim devolve o job RUNNING sem wake nem clobber", async () => {
    // Leitura vê PENDING; o CAS do requeue não bate (worker reivindicou no
    // meio); a releitura mostra RUNNING — enqueue não toca no lock alheio.
    dbState.selectQueue = [
      [{ id: "job-corrida", status: "PENDING" }],
      [{ id: "job-corrida", status: "RUNNING" }],
    ];
    dbState.requeuedRows = [];

    const result = await enqueueMissionExecutionJob(OPTS);

    expect(result.job).toMatchObject({ id: "job-corrida", status: "RUNNING" });
    expect(result.created).toBe(false);
    expect(wakeMock).not.toHaveBeenCalled();
  });

  it("insert que perde a corrida (onConflictDoNothing) relê o job vencedor e reenfileira", async () => {
    dbState.selectQueue = [
      [],
      [{ id: "job-vencedor", status: "FAILED" }],
    ];
    dbState.insertedRows = [];
    dbState.requeuedRows = [{ id: "job-vencedor", status: "PENDING" }];

    const result = await enqueueMissionExecutionJob(OPTS);

    expect(result.job).toMatchObject({ id: "job-vencedor", status: "PENDING" });
    expect(result.created).toBe(false);
    expect(wakeMock).toHaveBeenCalledOnce();
  });

  it("não marca lastError quando o publish funciona", async () => {
    dbState.existingRows = [];
    dbState.insertedRows = [{ id: "job-novo", status: "PENDING" }];

    await enqueueMissionExecutionJob(OPTS);

    expect(dbState.updatePatches).toEqual([]);
  });
});
