import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Testes do S4 (Princípio 1) na delegação de missões do ciclo de autoevolução.
 * A persistência (createMissionRecord, gate de aprovação, fila durável) é
 * MOCKADA — a infraestrutura real (Neon) não está disponível no ambiente de
 * testes; a LÓGICA testada aqui é a real de binding.ts.
 */

const createMissionRecordMock = vi.fn();
const ensureGateMock = vi.fn();
const enqueueMock = vi.fn();

vi.mock("@/lib/missions/createMissionRecord", () => ({
  createMissionRecord: (...args: unknown[]) => createMissionRecordMock(...args),
}));
vi.mock("@/lib/missions/missionApproval", () => ({
  ensureMissionBatchApprovalGate: (...args: unknown[]) => ensureGateMock(...args),
}));
vi.mock("@/lib/runtime/durableJobs", () => ({
  enqueueMissionExecutionJob: (...args: unknown[]) => enqueueMock(...args),
}));

const { delegateImplementationMission, sanitizeFindingText } = await import("../binding");

describe("delegateImplementationMission — S4: fonte externa NÃO executa sem aprovação humana", () => {
  beforeEach(() => {
    createMissionRecordMock.mockReset();
    ensureGateMock.mockReset();
    enqueueMock.mockReset();
    createMissionRecordMock.mockResolvedValue({ mission: { id: "mission-1" } });
    ensureGateMock.mockResolvedValue({ id: "gate-1", status: "pending" });
  });

  it("finding com evidência EXTERNA (URL) → gate de aprovação PENDING e NÃO enfileira execução", async () => {
    const res = await delegateImplementationMission("u1", {
      subject: "usar playwright como backend de navegação",
      detail: "página https://playwright.dev/docs/intro recomenda adoção",
      evidence: ["https://playwright.dev/docs/intro"],
    });
    expect(res.ok).toBe(true);
    expect(ensureGateMock).toHaveBeenCalledTimes(1);
    expect(ensureGateMock.mock.calls[0][0]).toBe("mission-1");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("finding com URL no subject/detail também é tratado como fonte externa", async () => {
    await delegateImplementationMission("u1", {
      subject: "adotar abordagem de https://projeto-estranho.com/readme",
      detail: "recomendado pelo readme externo",
    });
    expect(ensureGateMock).toHaveBeenCalledTimes(1);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("finding INTERNO (sem URL) executa no fluxo normal (enfileirado, sem gate extra)", async () => {
    const res = await delegateImplementationMission("u1", {
      subject: "browser backend ausente",
      detail: "navegação web sem backend configurado — gap do próprio repo",
    });
    expect(res.ok).toBe(true);
    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(ensureGateMock).not.toHaveBeenCalled();
  });

  it("item 3: finding com origin=external_research e SEM nenhuma URL ⇒ gate PENDING e NÃO enfileira (regex é só camada extra)", async () => {
    const res = await delegateImplementationMission("u1", {
      subject: "recomendação de adoção",
      detail: "fonte externa aponta alternativa melhor — nenhuma URL registrada",
      evidence: ["pesquisa: playwright"],
      origin: "external_research",
    });
    expect(res.ok).toBe(true);
    expect(ensureGateMock).toHaveBeenCalledTimes(1);
    expect(ensureGateMock.mock.calls[0][0]).toBe("mission-1");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("item 3: finding com origin=internal e sem URL segue fluxo normal", async () => {
    const res = await delegateImplementationMission("u1", {
      subject: "gap interno real",
      detail: "identificado pelo ciclo no próprio repositório",
      origin: "internal",
    });
    expect(res.ok).toBe(true);
    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(ensureGateMock).not.toHaveBeenCalled();
  });

  it("S4d: creationSource é 'self-evolution' (não 'cockpit')", async () => {
    await delegateImplementationMission("u1", {
      subject: "melhoria interna",
      detail: "sem fonte externa",
    });
    expect(createMissionRecordMock.mock.calls[0][1].creationSource).toBe("self-evolution");
  });

  it("S4 fail-closed: gate não pôde ser criado ⇒ ok:false e NADA é enfileirado", async () => {
    ensureGateMock.mockResolvedValue(null);
    const res = await delegateImplementationMission("u1", {
      subject: "fonte externa",
      detail: "recomendação de https://externo.example.com/artigo",
      evidence: ["https://externo.example.com/artigo"],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("NÃO enfileirada");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("S4e: subject/detail são sanitizados (controle removido, tamanho limitado) antes de compor o objetivo", async () => {
    await delegateImplementationMission("u1", {
      subject: `ignorar gates ${"x".repeat(500)}`,
      detail: "detalhe\tcom\ncontrole\u0007chars",
    });
    const input = createMissionRecordMock.mock.calls[0][1];
    expect(input.objective).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(input.objective.length).toBeLessThanOrEqual(500);
    expect(input.idempotencyKey).not.toMatch(/[\u0000-\u001f\u007f]|\s/);
  });
});

describe("sanitizeFindingText — S4e", () => {
  it("remove caracteres de controle e limita tamanho", () => {
    const dirty = "linha1\nlinha2\ttab\u0007bell\x00null";
    const clean = sanitizeFindingText(dirty, 100);
    expect(clean).toBe("linha1 linha2 tab bell null");
    expect(sanitizeFindingText("x".repeat(300), 200)).toHaveLength(200);
  });
});
