/**
 * Prova do item 3 no mecanismo REAL do worker: enquanto existe gate de lote
 * PENDING, `ensureMissionBatchApprovalGate` devolve o gate — e
 * `runAutonomousMissionServer` (lib/cockpit/runAutonomousMissionServer.ts,
 * ramo `if (batchGate) return … waitingApproval`) retorna ANTES de chamar
 * `runNextMissionGraphNodeSerial`, ou seja, a missão NÃO executa. Só quando
 * o gate está 'executed' é que o fluxo de execução prossegue.
 * O banco é mockado (Neon indisponível); a lógica testada é a real.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const selectRowsMock = vi.fn();
const createWriteGateMock = vi.fn();

vi.mock("@plutao/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@plutao/db")>()),
  createDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async () => selectRowsMock(),
          }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/connectors/gates", () => ({
  createWriteGate: (...args: unknown[]) => createWriteGateMock(...args),
}));

const { ensureMissionBatchApprovalGate, hasMissionBatchGrant, isBatchGrantValid } =
  await import("../missionApproval");

const inOneHour = () => new Date(Date.now() + 60 * 60 * 1000);
const oneHourAgo = () => new Date(Date.now() - 60 * 60 * 1000);

describe("ensureMissionBatchApprovalGate — worker não executa missão com gate pendente", () => {
  beforeEach(() => {
    selectRowsMock.mockReset();
    createWriteGateMock.mockReset();
  });

  it("gate PENDING existente ⇒ devolve o gate (worker retorna waitingApproval sem executar)", async () => {
    selectRowsMock.mockResolvedValue([
      { id: "gate-1", status: "pending", expiresAt: inOneHour() },
    ]);
    const gate = await ensureMissionBatchApprovalGate("mission-1", "u1", {
      executionId: "exec-1",
      objective: "obj",
      nodeTitles: ["n1"],
    });
    expect(gate).not.toBeNull();
    expect(gate?.status).toBe("pending");
    expect(createWriteGateMock).not.toHaveBeenCalled();
  });

  it("gate EXECUTADO e vigente ⇒ devolve null (única condição em que a execução prossegue)", async () => {
    selectRowsMock.mockResolvedValue([
      { id: "gate-1", status: "executed", expiresAt: inOneHour() },
    ]);
    const gate = await ensureMissionBatchApprovalGate("mission-1", "u1", {
      executionId: "exec-1",
      objective: "obj",
      nodeTitles: ["n1"],
    });
    expect(gate).toBeNull();
    expect(createWriteGateMock).not.toHaveBeenCalled();
  });

  it("sem gate anterior ⇒ cria gate PENDING (nascimento bloqueado até aprovação humana)", async () => {
    selectRowsMock.mockResolvedValue([]);
    createWriteGateMock.mockResolvedValue({ id: "gate-new", status: "pending" });
    const gate = await ensureMissionBatchApprovalGate("mission-2", "u1", {
      executionId: null,
      objective: "obj",
      nodeTitles: ["n1"],
    });
    expect(gate?.status).toBe("pending");
    expect(createWriteGateMock).toHaveBeenCalledTimes(1);
  });
});

describe("expiração do grant em lote (furo 2: aprovação não vale para sempre)", () => {
  beforeEach(() => {
    selectRowsMock.mockReset();
    createWriteGateMock.mockReset();
  });

  it("isBatchGrantValid: executado dentro do prazo vale; expirado não", () => {
    expect(isBatchGrantValid({ status: "executed", expiresAt: inOneHour() })).toBe(true);
    expect(isBatchGrantValid({ status: "executed", expiresAt: oneHourAgo() })).toBe(false);
    expect(isBatchGrantValid({ status: "pending", expiresAt: inOneHour() })).toBe(false);
  });

  it("hasMissionBatchGrant: grant executado mas expirado NÃO auto-aprova", async () => {
    selectRowsMock.mockResolvedValue([
      { id: "gate-1", status: "executed", expiresAt: oneHourAgo() },
    ]);
    expect(await hasMissionBatchGrant("mission-1", "u1")).toBe(false);
  });

  it("hasMissionBatchGrant: grant executado e vigente auto-aprova", async () => {
    selectRowsMock.mockResolvedValue([
      { id: "gate-1", status: "executed", expiresAt: inOneHour() },
    ]);
    expect(await hasMissionBatchGrant("mission-1", "u1")).toBe(true);
  });

  it("grant expirado ⇒ ensure cria NOVO gate pendente (missão volta a pedir autorização)", async () => {
    selectRowsMock.mockResolvedValue([
      { id: "gate-1", status: "executed", expiresAt: oneHourAgo() },
    ]);
    createWriteGateMock.mockResolvedValue({ id: "gate-new", status: "pending" });
    const gate = await ensureMissionBatchApprovalGate("mission-1", "u1", {
      executionId: null,
      objective: "obj",
      nodeTitles: ["n1"],
    });
    expect(gate?.status).toBe("pending");
    expect(createWriteGateMock).toHaveBeenCalledTimes(1);
  });
});
