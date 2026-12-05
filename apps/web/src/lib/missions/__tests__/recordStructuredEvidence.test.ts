/**
 * Teste do PRODUTOR de evidência estruturada (item 2): gravação REAL do
 * `{tipo, resultado, runId, commit?, objetivo?}` no jsonb missions.evidence.
 * O banco é mockado (Neon indisponível no ambiente de testes); a lógica de
 * leitura-append-update testada é a real de recordStructuredEvidence.ts.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const selectResultMock = vi.fn();
const updateSetMock = vi.fn();
const updateWhereMock = vi.fn();

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => selectResultMock(),
        }),
      }),
    }),
    update: () => ({
      set: (vals: Record<string, unknown>) => {
        updateSetMock(vals);
        return { where: updateWhereMock };
      },
    }),
  }),
}));

const { recordStructuredEvidence } = await import("../recordStructuredEvidence");

describe("recordStructuredEvidence — produtor da evidência {tipo, resultado, runId, commit, objetivo}", () => {
  beforeEach(() => {
    selectResultMock.mockReset();
    updateSetMock.mockReset();
    updateWhereMock.mockReset();
    updateWhereMock.mockResolvedValue(undefined);
  });

  it("faz append do item estruturado preservando evidências pré-existentes (outros formatos)", async () => {
    const legacy = [{ id: "e1", type: "model_error", status: "error", content: "boom" }];
    selectResultMock.mockResolvedValue([{ evidence: legacy }]);
    const ok = await recordStructuredEvidence("u1", "m1", {
      tipo: "tests",
      resultado: "passed",
      runId: "exec-1",
      commit: "abc1234",
      objetivo: "browser backend",
    });
    expect(ok).toBe(true);
    const written = updateSetMock.mock.calls[0][0].evidence as unknown[];
    expect(written).toHaveLength(2);
    expect(written[0]).toEqual(legacy[0]);
    expect(written[1]).toMatchObject({
      tipo: "tests",
      resultado: "passed",
      runId: "exec-1",
      commit: "abc1234",
      objetivo: "browser backend",
    });
  });

  it("missão inexistente ⇒ não grava (retorna false)", async () => {
    selectResultMock.mockResolvedValue([]);
    const ok = await recordStructuredEvidence("u1", "missing", {
      tipo: "tests",
      resultado: "passed",
    });
    expect(ok).toBe(false);
    expect(updateSetMock).not.toHaveBeenCalled();
  });

  it("item inválido (sem tipo ou resultado fora do enum) ⇒ recusado sem tocar o banco", async () => {
    expect(await recordStructuredEvidence("u1", "m1", { tipo: "", resultado: "passed" })).toBe(false);
    expect(
      await recordStructuredEvidence("u1", "m1", {
        tipo: "tests",
        resultado: "unknown" as "passed",
      })
    ).toBe(false);
    expect(updateSetMock).not.toHaveBeenCalled();
  });

  it("falha de persistência nunca propaga (best-effort, retorna false)", async () => {
    selectResultMock.mockRejectedValue(new Error("db down"));
    const ok = await recordStructuredEvidence("u1", "m1", { tipo: "ci", resultado: "failed" });
    expect(ok).toBe(false);
  });
});
