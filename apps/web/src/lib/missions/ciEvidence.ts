/**
 * Produtor da evidência de CI do ciclo de autoevolução (issue #223, item 1):
 * quando a missão abriu PR via tool github (`github.prs.create`), consulta o
 * status REAL de CI (check-runs do commit head) e grava
 * `{tipo:"ci", resultado, runId, commit, objetivo}` — e `{tipo:"tests"}` quando
 * checks de teste rodaram de fato — em `missions.evidence` via
 * recordStructuredEvidence.
 *
 * Momento da consulta: verificação da missão (VERIFYING em
 * runAutonomousMissionServer), quando o PR já existe e o CI teve janela para
 * rodar. Fail-closed em TODOS os casos duvidosos:
 *   - sem PR aberto pela missão → nada é gravado;
 *   - sem check-runs no commit (repo sem CI) → nada é gravado;
 *   - checks ainda pendentes → nada é gravado (falso "passed" é pior que nada);
 *   - qualquer check concluído com conclusão diferente de success/neutral/skipped
 *     → `resultado:"failed"`.
 */

import { getAccessToken } from "@/lib/connectors/service";
import { getOwnedMission, parseEvidence } from "@/lib/missions/ownership";
import { recordStructuredEvidence } from "@/lib/missions/recordStructuredEvidence";
import { sanitizeError } from "@/lib/security/sanitize";

export type MissionPrReference = {
  owner: string;
  repo: string;
  number: number;
  htmlUrl: string;
};

/**
 * Extrai a referência do PR que a missão abriu via tool github a partir da
 * evidência legada já persistida (`tool_result` do dispatcher contém a URL do
 * PR). Sem efeito colateral: leitura pura.
 */
export function extractMissionPr(evidence: unknown): MissionPrReference | null {
  if (!Array.isArray(evidence)) return null;
  const items = parseEvidence(evidence);
  const prUrl = /https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)/;
  let found: MissionPrReference | null = null;
  for (const item of items) {
    if (item.type !== "tool_result") continue;
    const match = item.content.match(prUrl);
    if (!match) continue;
    const [, owner, repo, number] = match;
    found = {
      owner,
      repo,
      number: Number(number),
      htmlUrl: `https://github.com/${owner}/${repo}/pull/${number}`,
    };
  }
  return found;
}

type CheckRun = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  htmlUrl: string | null;
};

export type CiSummary = {
  pending: boolean;
  failed: boolean;
  ranTests: boolean;
  checks: CheckRun[];
};

const SUCCESS_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);
const TEST_CHECK_PATTERN = /test|vitest|jest|playwright|pytest|cypress/i;

export function summarizeCheckRuns(data: unknown): CiSummary {
  const runs = (() => {
    if (!data || typeof data !== "object") return [];
    const list = (data as { check_runs?: unknown }).check_runs;
    return Array.isArray(list) ? list : [];
  })();
  const checks: CheckRun[] = runs
    .filter((r): r is Record<string, unknown> => r != null && typeof r === "object")
    .map((r) => ({
      id: Number(r.id ?? 0),
      name: String(r.name ?? ""),
      status: String(r.status ?? ""),
      conclusion: typeof r.conclusion === "string" ? r.conclusion : null,
      htmlUrl: typeof r.html_url === "string" ? r.html_url : null,
    }));
  const completed = checks.filter((c) => c.status === "completed");
  return {
    pending: completed.length < checks.length || checks.length === 0,
    failed: completed.some((c) => !c.conclusion || !SUCCESS_CONCLUSIONS.has(c.conclusion)),
    ranTests: completed.some((c) => TEST_CHECK_PATTERN.test(c.name)),
    checks,
  };
}

type GhResult = { ok: true; status: number; data: unknown } | { ok: false; status: number; error: string };

async function ghJson(
  token: string,
  path: string,
  fetchImpl: typeof fetch
): Promise<GhResult> {
  const res = await fetchImpl(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Plutao-OS",
    },
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* keep raw text */
  }
  if (!res.ok) {
    const msg =
      data && typeof data === "object" && "message" in data
        ? String((data as { message: unknown }).message)
        : `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: msg };
  }
  return { ok: true, status: res.status, data };
}

export type RecordCiEvidenceOptions = {
  userId: string;
  missionId: string;
  /** Objetivo da missão (registrado em `objetivo`). Fallback: objective da missão. */
  objetivo?: string;
  /** Injetável para testes determinísticos. */
  fetchImpl?: typeof fetch;
};

/**
 * Consulta o CI do PR aberto pela missão e grava a evidência estruturada.
 * Retorna `true` apenas se algum item `{tipo:"ci"|"tests"}` foi gravado.
 * Erros são registrados e NUNCA interrompem a verificação da missão.
 */
export async function recordCiEvidenceForMission(
  opts: RecordCiEvidenceOptions
): Promise<boolean> {
  const { userId, missionId } = opts;
  if (!userId || !missionId) return false;
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const mission = await getOwnedMission(missionId, userId);
    if (!mission) return false;
    const pr = extractMissionPr(mission.evidence);
    if (!pr) return false;
    const token = await getAccessToken(userId, "github");
    if (!token) return false;

    const prRes = await ghJson(
      token,
      `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/pulls/${pr.number}`,
      fetchImpl
    );
    if (!prRes.ok) return false;
    const headSha = String(
      (prRes.data as { head?: { sha?: unknown } })?.head?.sha ?? ""
    );
    if (!headSha) return false;

    const checksRes = await ghJson(
      token,
      `/repos/${encodeURIComponent(pr.owner)}/${encodeURIComponent(pr.repo)}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`,
      fetchImpl
    );
    if (!checksRes.ok) return false;
    const summary = summarizeCheckRuns(checksRes.data);
    // Fail-closed: sem check-runs concluídos não existe resultado de CI real.
    if (summary.pending || summary.checks.length === 0) return false;

    const objetivo = (opts.objetivo ?? String(mission.objective ?? "")).slice(0, 300);
    const runId = summary.checks[0]?.htmlUrl ?? String(summary.checks[0]?.id ?? headSha);
    let recorded = await recordStructuredEvidence(userId, missionId, {
      tipo: "ci",
      resultado: summary.failed ? "failed" : "passed",
      runId,
      commit: headSha,
      objetivo,
    });
    if (summary.ranTests) {
      const testsRecorded = await recordStructuredEvidence(userId, missionId, {
        tipo: "tests",
        resultado: summary.failed ? "failed" : "passed",
        runId,
        commit: headSha,
        objetivo,
      });
      recorded = recorded || testsRecorded;
    }
    return recorded;
  } catch (err) {
    console.error("[recordCiEvidenceForMission]", sanitizeError(err, "CI_EVIDENCE_FAILED"));
    return false;
  }
}
