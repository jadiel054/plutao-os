/**
 * Relatório consolidado do ciclo de autoevolução — derivado EXCLUSIVAMENTE
 * do journal persistido (`evolution_cycles`): alterações, decisões,
 * problemas encontrados e pendências. Determinístico e verificável.
 */

import type {
  EvolutionCycleRecord,
  EvolutionCycleStore,
} from "./cycleStore";

export type CycleReportInput = {
  cycleId: string;
  startedAt: string;
  completedAt: string | null;
  status: EvolutionCycleRecord["status"];
  findings: EvolutionCycleRecord["findings"];
  decisions: EvolutionCycleRecord["decisions"];
  results: EvolutionCycleRecord["results"];
  missionId: string | null;
};

export function buildCycleReport(input: CycleReportInput): string {
  const lines: string[] = [];
  lines.push(`# Ciclo de autoevolução ${input.cycleId}`);
  lines.push("");
  lines.push(`- Status: ${input.status}`);
  lines.push(`- Início: ${input.startedAt}${input.completedAt ? ` — fim: ${input.completedAt}` : " (em andamento)"}`);
  if (input.missionId) lines.push(`- Missão de implementação: ${input.missionId}`);
  lines.push("");

  lines.push(`## Findings (${input.findings.length})`);
  for (const f of input.findings) {
    lines.push(`- [${f.priority}/${f.kind}] ${f.subject} — ${f.detail}`);
    if (f.evidence.length > 0) lines.push(`  - evidências: ${f.evidence.slice(0, 3).join("; ")}`);
  }
  if (input.findings.length === 0) lines.push("- (nenhum)");

  lines.push("");
  lines.push(`## Decisões (${input.decisions.length})`);
  for (const d of input.decisions) {
    lines.push(`- ${d.action}: ${d.justification}`);
  }
  if (input.decisions.length === 0) lines.push("- (nenhuma)");

  lines.push("");
  lines.push(`## Resultados (${input.results.length})`);
  for (const r of input.results) {
    lines.push(`- [${r.status}] ${r.detail}${r.missionId ? ` (missão ${r.missionId})` : ""}`);
  }
  if (input.results.length === 0) lines.push("- (nenhum)");

  lines.push("");
  lines.push("## Pendências");
  const delegated = input.results.some((r) => r.missionId);
  if (delegated) {
    lines.push("- Acompanhar a missão delegada via supervisão (validação por CI/testes do runtime).");
  } else if (input.findings.some((f) => f.priority === "high")) {
    lines.push("- Findings de prioridade alta sem delegação neste ciclo — retomar no próximo.");
  } else {
    lines.push("- Nenhuma pendência crítica; próxima iteração parte dos findings registrados.");
  }

  return lines.join("\n");
}

/** Relatório do último ciclo concluído (para tools e supervisão). */
export async function buildLatestCycleReport(
  userId: string,
  cycles: EvolutionCycleStore
): Promise<{ ok: true; report: string } | { ok: false; error: string }> {
  if (!(await cycles.available())) {
    return { ok: false, error: "tabela evolution_cycles indisponível (migration 0044 não aplicada?)" };
  }
  const rec = await cycles.latestCompleted(userId);
  if (!rec) return { ok: false, error: "nenhum ciclo concluído ainda" };
  return { ok: true, report: rec.report ?? buildCycleReport({
    cycleId: rec.id,
    startedAt: rec.startedAt,
    completedAt: rec.completedAt,
    status: rec.status,
    findings: rec.findings,
    decisions: rec.decisions,
    results: rec.results,
    missionId: rec.missionId,
  }) };
}
