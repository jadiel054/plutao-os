/**
 * Teste do PRODUTOR de evidência de CI (issue #223, item 1): quando a missão
 * abriu PR via tool github, consulta o status REAL de CI (check-runs do commit
 * head) e grava `{tipo:"ci"}` (+ `{tipo:"tests"}` quando checks de teste
 * rodaram) via recordStructuredEvidence. Rede e banco mockados.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const getOwnedMissionMock = vi.fn();
const getAccessTokenMock = vi.fn();
const recordStructuredEvidenceMock = vi.fn();

vi.mock("@/lib/missions/ownership", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/missions/ownership")>()),
  getOwnedMission: (...args: unknown[]) => getOwnedMissionMock(...args),
}));

vi.mock("@/lib/connectors/service", () => ({
  getAccessToken: (...args: unknown[]) => getAccessTokenMock(...args),
}));

vi.mock("@/lib/missions/recordStructuredEvidence", () => ({
  recordStructuredEvidence: (...args: unknown[]) => recordStructuredEvidenceMock(...args),
}));

const { extractMissionPr, recordCiEvidenceForMission, summarizeCheckRuns } = await import(
  "../ciEvidence"
);

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return new Response(JSON.stringify(data), { status: ok ? 200 : status });
}

function fetchStub(routes: Record<string, unknown>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const data = Object.entries(routes).find(([path]) => url.includes(path))?.[1];
    if (data === undefined) return jsonResponse({ message: "Not Found" }, false, 404);
    return jsonResponse(data);
  }) as typeof fetch;
}

const legacyPrEvidence = [
  {
    id: "e1",
    type: "tool_result",
    content: "tool:github → Pull Request #42 aberto com sucesso em owner/repo\nURL: https://github.com/owner/repo/pull/42",
    source: "tool_dispatcher",
    taskId: null,
    missionId: "m1",
    createdAt: "2026-01-01T00:00:00Z",
  },
];

describe("extractMissionPr — PR aberto pela missão via tool github", () => {
  it("extrai owner/repo/número da URL do PR na evidência legada", () => {
    expect(extractMissionPr(legacyPrEvidence)).toEqual({
      owner: "owner",
      repo: "repo",
      number: 42,
      htmlUrl: "https://github.com/owner/repo/pull/42",
    });
  });

  it("sem PR aberto ⇒ null (fail-closed)", () => {
    expect(extractMissionPr([])).toBeNull();
    expect(
      extractMissionPr([
        { id: "e1", type: "tool_result", content: "tool:github → branches listadas", source: "tool_dispatcher", createdAt: "x" },
      ])
    ).toBeNull();
    expect(extractMissionPr(null)).toBeNull();
  });

  it("fica com o PR mais recente quando há mais de um", () => {
    const evidence = [
      ...legacyPrEvidence,
      { id: "e2", type: "tool_result", content: "URL: https://github.com/owner/repo/pull/99", source: "tool_dispatcher", createdAt: "y" },
    ];
    expect(extractMissionPr(evidence)?.number).toBe(99);
  });
});

describe("summarizeCheckRuns — mapeamento honesto de check-runs", () => {
  it("checks concluídos com success ⇒ passed, sem pendência", () => {
    const s = summarizeCheckRuns({
      check_runs: [
        { id: 1, name: "build", status: "completed", conclusion: "success", html_url: "u1" },
      ],
    });
    expect(s).toMatchObject({ pending: false, failed: false, ranTests: false });
  });

  it("check com conclusion failure ⇒ failed", () => {
    const s = summarizeCheckRuns({
      check_runs: [
        { id: 1, name: "build", status: "completed", conclusion: "success" },
        { id: 2, name: "tests", status: "completed", conclusion: "failure" },
      ],
    });
    expect(s).toMatchObject({ pending: false, failed: true, ranTests: true });
  });

  it("check em andamento ⇒ pending (nada é gravado)", () => {
    const s = summarizeCheckRuns({
      check_runs: [{ id: 1, name: "ci", status: "in_progress", conclusion: null }],
    });
    expect(s.pending).toBe(true);
  });

  it("lista vazia ⇒ pending (repo sem CI não vira passed)", () => {
    expect(summarizeCheckRuns({ check_runs: [] }).pending).toBe(true);
  });
});

describe("recordCiEvidenceForMission — produtor de evidência {tipo:\"ci\"}", () => {
  beforeEach(() => {
    getOwnedMissionMock.mockReset();
    getAccessTokenMock.mockReset();
    recordStructuredEvidenceMock.mockReset();
    recordStructuredEvidenceMock.mockResolvedValue(true);
  });

  it("caminho feliz: grava {tipo:ci} e {tipo:tests} com runId/commit/objetivo", async () => {
    getOwnedMissionMock.mockResolvedValue({
      id: "m1",
      userId: "u1",
      objective: "corrigir backend",
      evidence: legacyPrEvidence,
    });
    getAccessTokenMock.mockResolvedValue("tok");
    const impl = fetchStub({
      "/pulls/42": { head: { sha: "abc1234" } },
      "/commits/abc1234/check-runs": {
        check_runs: [
          { id: 1, name: "build", status: "completed", conclusion: "success", html_url: "https://ci/run/1" },
          { id: 2, name: "vitest", status: "completed", conclusion: "success", html_url: "https://ci/run/2" },
        ],
      },
    });
    const ok = await recordCiEvidenceForMission({
      userId: "u1",
      missionId: "m1",
      fetchImpl: impl,
    });
    expect(ok).toBe(true);
    expect(recordStructuredEvidenceMock).toHaveBeenCalledTimes(2);
    expect(recordStructuredEvidenceMock.mock.calls[0][2]).toMatchObject({
      tipo: "ci",
      resultado: "passed",
      runId: "https://ci/run/1",
      commit: "abc1234",
      objetivo: "corrigir backend",
    });
    expect(recordStructuredEvidenceMock.mock.calls[1][2]).toMatchObject({
      tipo: "tests",
      resultado: "passed",
      commit: "abc1234",
    });
  });

  it("check falho ⇒ grava {tipo:ci, resultado:failed} e {tipo:tests, resultado:failed}", async () => {
    getOwnedMissionMock.mockResolvedValue({
      objective: "x",
      evidence: legacyPrEvidence,
    });
    getAccessTokenMock.mockResolvedValue("tok");
    const impl = fetchStub({
      "/pulls/42": { head: { sha: "deadbeef" } },
      "/commits/deadbeef/check-runs": {
        check_runs: [{ id: 7, name: "tests", status: "completed", conclusion: "failure", html_url: "u7" }],
      },
    });
    const ok = await recordCiEvidenceForMission({ userId: "u1", missionId: "m1", fetchImpl: impl });
    expect(ok).toBe(true);
    expect(recordStructuredEvidenceMock.mock.calls[0][2]).toMatchObject({ tipo: "ci", resultado: "failed" });
    expect(recordStructuredEvidenceMock.mock.calls[1][2]).toMatchObject({ tipo: "tests", resultado: "failed" });
  });

  it("checks pendentes ⇒ NADA é gravado (fail-closed, sem falso passed)", async () => {
    getOwnedMissionMock.mockResolvedValue({ objective: "x", evidence: legacyPrEvidence });
    getAccessTokenMock.mockResolvedValue("tok");
    const impl = fetchStub({
      "/pulls/42": { head: { sha: "abc" } },
      "/commits/abc/check-runs": {
        check_runs: [{ id: 1, name: "ci", status: "queued", conclusion: null }],
      },
    });
    await expect(
      recordCiEvidenceForMission({ userId: "u1", missionId: "m1", fetchImpl: impl })
    ).resolves.toBe(false);
    expect(recordStructuredEvidenceMock).not.toHaveBeenCalled();
  });

  it("repo sem check-runs ⇒ nada é gravado", async () => {
    getOwnedMissionMock.mockResolvedValue({ objective: "x", evidence: legacyPrEvidence });
    getAccessTokenMock.mockResolvedValue("tok");
    const impl = fetchStub({
      "/pulls/42": { head: { sha: "abc" } },
      "/commits/abc/check-runs": { check_runs: [] },
    });
    await expect(
      recordCiEvidenceForMission({ userId: "u1", missionId: "m1", fetchImpl: impl })
    ).resolves.toBe(false);
    expect(recordStructuredEvidenceMock).not.toHaveBeenCalled();
  });

  it("sem PR aberto pela missão, sem token ou sem head sha ⇒ nada é gravado", async () => {
    getOwnedMissionMock.mockResolvedValue({ objective: "x", evidence: [] });
    getAccessTokenMock.mockResolvedValue("tok");
    await expect(
      recordCiEvidenceForMission({ userId: "u1", missionId: "m1", fetchImpl: fetchStub({}) })
    ).resolves.toBe(false);

    getOwnedMissionMock.mockResolvedValue({ objective: "x", evidence: legacyPrEvidence });
    getAccessTokenMock.mockResolvedValue(null);
    await expect(
      recordCiEvidenceForMission({ userId: "u1", missionId: "m1", fetchImpl: fetchStub({}) })
    ).resolves.toBe(false);

    getAccessTokenMock.mockResolvedValue("tok");
    await expect(
      recordCiEvidenceForMission({
        userId: "u1",
        missionId: "m1",
        fetchImpl: fetchStub({ "/pulls/42": { head: {} } }),
      })
    ).resolves.toBe(false);
    expect(recordStructuredEvidenceMock).not.toHaveBeenCalled();
  });

  it("erro inesperado nunca propaga (best-effort)", async () => {
    getOwnedMissionMock.mockRejectedValue(new Error("db down"));
    await expect(
      recordCiEvidenceForMission({ userId: "u1", missionId: "m1", fetchImpl: fetchStub({}) })
    ).resolves.toBe(false);
  });
});
