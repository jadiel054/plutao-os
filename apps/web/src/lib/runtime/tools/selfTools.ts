/**
 * Tools INTERNAS `self.*` — autoconhecimento, autoevolução e supervisão da
 * Nix, expostas ao runtime pelo mesmo pipeline de todas as tools
 * (dispatcher + registro de capacidades + auditoria). Leitura/conhecimento
 * NUNCA concede autorização: escritas no repositório continuam
 * EXCLUSIVAMENTE na tool `github` (gates + autonomy).
 */

import type { ToolResult } from "./types";
import { sanitizeText } from "@/lib/security/sanitize";
import {
  classifyPathRisk,
  classifyPlanRisk,
} from "@/lib/selfknowledge/riskPolicy";
import {
  createDrizzleRepoKnowledgeStore,
  DEFAULT_REPO,
  type RepoKnowledgeQuery,
} from "@/lib/selfknowledge/repoStore";
import { refreshRepoKnowledge } from "@/lib/evolution/binding";
import { advanceEvolutionCycle, type EvolutionDeps } from "@/lib/evolution/cycle";
import { createProductionEvolutionDeps } from "@/lib/evolution/binding";
import { buildLatestCycleReport } from "@/lib/evolution/report";
import { runSupervision } from "@/lib/evolution/supervision";

const start = () => Date.now();

function fail(tool: string, input: string, error: string): ToolResult {
  return { ok: false, tool, input, error, durationMs: Date.now() - start() };
}

function parseJson(input: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(input ?? "{}"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** self.repo.refresh — atualiza o autoconhecimento do repositório (incremental por HEAD SHA). */
export async function runSelfRepoRefresh(input: string, userId: string): Promise<ToolResult> {
  const result = await refreshRepoKnowledge(userId);
  if (!result.ok) {
    return fail("self.repo.refresh", input, `${result.code}: ${result.error}`);
  }
  const output = result.skipped
    ? `Autoconhecimento em dia (HEAD ${result.headSha.slice(0, 7)}) — nada a reescanear.`
    : `Autoconhecimento atualizado: ${result.entriesStored} caminho(s) persistido(s), ${result.relationsMapped} arquivo(s) com relações mapeadas (HEAD ${result.headSha.slice(0, 7)}).`;
  return { ok: true, tool: "self.repo.refresh", input, output, durationMs: Date.now() - start() };
}

/** self.repo.query — consulta o conhecimento estrutural persistido. */
export async function runSelfRepoQuery(input: string, userId: string): Promise<ToolResult> {
  const parsed = parseJson(input);
  const query: RepoKnowledgeQuery = {
    module: typeof parsed.module === "string" ? sanitizeText(parsed.module).slice(0, 120) : null,
    riskTier: parsed.riskTier === "critical" || parsed.riskTier === "relevant" || parsed.riskTier === "normal" ? parsed.riskTier : null,
    pathPrefix: typeof parsed.pathPrefix === "string" ? sanitizeText(parsed.pathPrefix).slice(0, 200) : null,
    pathContains: typeof parsed.pathContains === "string" ? sanitizeText(parsed.pathContains).slice(0, 200) : null,
    limit: typeof parsed.limit === "number" ? Math.min(200, Math.max(1, Math.floor(parsed.limit))) : 50,
  };
  const store = createDrizzleRepoKnowledgeStore();
  if (!(await store.available())) {
    return fail("self.repo.query", input, "tabela repo_knowledge indisponível (migration 0044 não aplicada?). Rode self.repo.refresh após aplicar a migration.");
  }
  const entries = await store.list(userId, DEFAULT_REPO, query);
  if (entries.length === 0) {
    return { ok: true, tool: "self.repo.query", input, output: "Nenhum caminho conhecido para esta consulta. Rode self.repo.refresh para escanear o repositório.", durationMs: Date.now() - start() };
  }
  const lines = entries.map((e) => `- [${e.riskTier}] ${e.path} — ${e.purpose ?? "sem propósito registrado"}${e.module ? ` (módulo ${e.module})` : ""}${e.relations.length > 0 ? ` → ${e.relations.slice(0, 3).join(", ")}` : ""}`);
  const output = [`${entries.length} caminho(s) (HEAD ${entries[0].headSha.slice(0, 7)}):`, ...lines].join("\n");
  return { ok: true, tool: "self.repo.query", input, output: output.slice(0, 6000), durationMs: Date.now() - start() };
}

/** self.repo.risk — classifica o risco de um plano de alteração por caminho. */
export async function runSelfRepoRisk(input: string): Promise<ToolResult> {
  const parsed = parseJson(input);
  const rawPaths = Array.isArray(parsed.paths) ? parsed.paths : [];
  const paths = rawPaths.filter((p): p is string => typeof p === "string").map((p) => p.trim()).filter(Boolean).slice(0, 100);
  if (paths.length === 0) {
    return fail("self.repo.risk", input, 'Informe "paths": lista de caminhos a classificar (1-100).');
  }
  const plan = classifyPlanRisk(paths);
  const perPath = paths.map((p) => {
    const c = classifyPathRisk(p);
    return `- [${c.tier}] ${p} — ${c.reason}`;
  });
  const output = [
    `Risco do PLANO: ${plan.tier.toUpperCase()} — ${plan.reason}`,
    plan.tier === "critical"
      ? "Alterações em caminhos críticos EXIGEM autorização explícita do usuário — nunca auto-aprovadas, mesmo em modo full."
      : plan.tier === "relevant"
        ? "Executar com isolamento (branch/PR), testes e rollback via PR."
        : "Operação normal — execução autônoma permitida.",
    ...perPath,
  ].join("\n");
  return { ok: true, tool: "self.repo.risk", input, output: output.slice(0, 6000), durationMs: Date.now() - start() };
}

/** self.evolution.status — estado do ciclo + último relatório consolidado. */
export async function runSelfEvolutionStatus(input: string, userId: string): Promise<ToolResult> {
  const deps: Pick<EvolutionDeps, "cycles"> = { cycles: createProductionEvolutionDeps(userId).cycles };
  if (!(await deps.cycles.available())) {
    return fail("self.evolution.status", input, "tabela evolution_cycles indisponível (migration 0044 não aplicada?).");
  }
  const running = await deps.cycles.latestRunning(userId);
  const reportResult = await buildLatestCycleReport(userId, deps.cycles);
  const lines: string[] = [];
  if (running) {
    lines.push(`Ciclo em andamento: ${running.id} — passo ${running.step}/12, trigger ${running.trigger}, ${running.findings.length} finding(s), ${running.decisions.length} decisão(ões).`);
  } else {
    lines.push("Nenhum ciclo em andamento (aguardando próxima janela do cron de autoevolução).");
  }
  lines.push("");
  lines.push(reportResult.ok ? reportResult.report : `Último ciclo: ${reportResult.error}`);
  return { ok: true, tool: "self.evolution.status", input, output: lines.join("\n").slice(0, 6000), durationMs: Date.now() - start() };
}

/** self.evolution.start — avança o ciclo (até maxSteps nesta chamada). */
export async function runSelfEvolutionStart(input: string, userId: string): Promise<ToolResult> {
  const parsed = parseJson(input);
  const maxStepsPerRun = typeof parsed.maxSteps === "number" ? Math.min(12, Math.max(1, Math.floor(parsed.maxSteps))) : 12;
  const production = createProductionEvolutionDeps(userId);
  const deps: EvolutionDeps = {
    cycles: production.cycles,
    repo: production.repo,
    assessCapabilities: production.assessCapabilities,
    identifyGaps: production.identifyGaps,
    research: production.research,
    delegateImplementation: production.delegateImplementation,
    maxStepsPerRun,
  };
  const trigger =
    typeof parsed.trigger === "string" && ["cron", "manual", "supervision"].includes(parsed.trigger)
      ? parsed.trigger
      : "manual";
  const outcome = await advanceEvolutionCycle(userId, { deps, trigger });
  if (!outcome.ok) {
    return fail("self.evolution.start", input, `${outcome.code}: ${outcome.error}`);
  }
  const output = [
    `Ciclo ${outcome.cycleId}: status ${outcome.status}, passo ${outcome.currentStep}/12 (${outcome.stepsAdvanced} passo(s) nesta execução).`,
    outcome.report ? `\n${outcome.report}` : "",
  ].filter(Boolean).join("\n");
  return { ok: true, tool: "self.evolution.start", input, output: output.slice(0, 6000), durationMs: Date.now() - start() };
}

/** self.supervision.report — coordena bots/missões delegadas e devolve relatório. */
export async function runSelfSupervisionReport(input: string, userId: string): Promise<ToolResult> {
  const parsed = parseJson(input);
  const limit = typeof parsed.limit === "number" ? Math.min(50, Math.max(1, Math.floor(parsed.limit))) : 20;
  const redelegationBudget = typeof parsed.redelegationBudget === "number" ? Math.min(3, Math.max(0, Math.floor(parsed.redelegationBudget))) : 1;
  const result = await runSupervision({ userId, limit, redelegationBudget });
  if (!result.ok) {
    return fail("self.supervision.report", input, result.error);
  }
  return { ok: true, tool: "self.supervision.report", input, output: result.report.slice(0, 6000), durationMs: Date.now() - start() };
}
