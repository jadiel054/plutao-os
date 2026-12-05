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
import { createDrizzleRepoAnalysisStore } from "@/lib/selfknowledge/analysisStore";
import { askRepoKnowledge } from "@/lib/selfknowledge/repoAsk";
import { refreshRepoKnowledge } from "@/lib/evolution/binding";
import {
  advanceEvolutionCycle,
  TOTAL_STEPS,
  type EvolutionDeps,
} from "@/lib/evolution/cycle";
import {
  createProductionEvolutionDeps,
  getMissionStatusReal,
  runDeepResearchProduction,
} from "@/lib/evolution/binding";
import { buildLatestCycleReport } from "@/lib/evolution/report";
import { runSupervision } from "@/lib/evolution/supervision";
import { browserCapabilityStatus } from "@/lib/runtime/tools/browser";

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
    lines.push(`Ciclo em andamento: ${running.id} — passo ${running.step}/${TOTAL_STEPS}, trigger ${running.trigger}, ${running.findings.length} finding(s), ${running.decisions.length} decisão(ões).`);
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
  const maxStepsPerRun = typeof parsed.maxSteps === "number" ? Math.min(TOTAL_STEPS, Math.max(1, Math.floor(parsed.maxSteps))) : TOTAL_STEPS;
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
    `Ciclo ${outcome.cycleId}: status ${outcome.status}, passo ${outcome.currentStep}/${TOTAL_STEPS} (${outcome.stepsAdvanced} passo(s) nesta execução).`,
    outcome.report ? `\n${outcome.report}` : "",
  ].filter(Boolean).join("\n");
  return { ok: true, tool: "self.evolution.start", input, output: output.slice(0, 6000), durationMs: Date.now() - start() };
}

/** self.repo.ask — pergunta em linguagem natural sobre o próprio Plutão, com evidências. */
export async function runSelfRepoAsk(input: string, userId: string): Promise<ToolResult> {
  const parsed = parseJson(input);
  const question = typeof parsed.question === "string" ? sanitizeText(parsed.question).slice(0, 500) : "";
  if (!question) {
    return fail("self.repo.ask", input, 'Informe "question": pergunta em linguagem natural sobre o funcionamento do Plutão.');
  }
  const answer = await askRepoKnowledge({
    userId,
    question,
    analysis: createDrizzleRepoAnalysisStore(),
    structure: createDrizzleRepoKnowledgeStore(),
  });
  if (!answer.ok) {
    return fail("self.repo.ask", input, answer.error);
  }
  const coverageLine = answer.coverage
    ? `\nCobertura do conhecimento: ${answer.coverage.analyzed}/${answer.coverage.total} analisados, ${answer.coverage.partial} parciais, ${answer.coverage.pending} pendentes, ${answer.coverage.failed} falhas.`
    : "";
  const evidence = answer.evidence.map((e) => `- ${e.path}: ${e.why}`).join("\n");
  const gapLine = answer.gap
    ? `\nLACUNA NO CONHECIMENTO: não trate esta resposta como certeza completa.${answer.suggestedAction ? ` Próximo passo: ${answer.suggestedAction}.` : ""}`
    : "";
  const output = [answer.answer, coverageLine, gapLine, evidence ? `\nEvidências:\n${evidence}` : ""].filter(Boolean).join("\n");
  return { ok: true, tool: "self.repo.ask", input, output: output.slice(0, 6000), durationMs: Date.now() - start() };
}

/** self.research.run — pesquisa externa REAL (busca + leitura de páginas + memória). */
export async function runSelfResearchRun(input: string, userId: string): Promise<ToolResult> {
  const parsed = parseJson(input);
  const topic = typeof parsed.topic === "string" ? sanitizeText(parsed.topic).slice(0, 120) : "";
  const question = typeof parsed.question === "string" ? sanitizeText(parsed.question).slice(0, 500) : "";
  if (!topic || !question) {
    return fail("self.research.run", input, 'Informe "topic" e "question": objetivo e pergunta a investigar na web.');
  }
  const outcome = await runDeepResearchProduction(userId, topic, question);
  if (!outcome.ok) {
    return fail("self.research.run", input, outcome.error);
  }
  const lines = [
    outcome.status === "incomplete"
      ? `STATUS: PESQUISA INCOMPLETA — nenhuma fonte efetivamente lida, apenas snippets. NÃO é sucesso de pesquisa profunda.`
      : `Pesquisa concluída: "${question}" (tópico: ${topic}).`,
    `Síntese: ${outcome.synthesis === "model" ? "análise semântica por MODELO DE IA" : "DETERMINÍSTICA (sem modelo de IA)"}${outcome.synthesisNote ? ` — ${outcome.synthesisNote}` : ""}.`,
    `Modo de navegação: HTTP direto com guard SSRF completo — browser visual ${browserCapabilityStatus().enabled ? "ativo" : "indisponível (a pesquisa de fontes NÃO depende dele)"}.`,
    outcome.sessionId ? `Sessão persistida: ${outcome.sessionId}${outcome.previousSessionId ? ` (atualiza sessão ${outcome.previousSessionId})` : ""}` : "sessão não persistida (tabela indisponível)",
    `Fontes EFETIVAMENTE lidas (${outcome.sourcesRead.length}): ${outcome.sourcesRead.map((s) => s.url).slice(0, 5).join(", ") || "nenhuma"}.`,
    outcome.snippetsOnly.length > 0 ? `Fontes apenas com snippet (não usadas como evidência): ${outcome.snippetsOnly.length}.` : "",
    outcome.changedSinceLast !== null ? `Mudanças desde a última pesquisa: ${outcome.changedSinceLast ? "SIM" : "nenhuma"}${outcome.changeDetails.length > 0 ? ` — ${outcome.changeDetails.slice(0, 3).join("; ")}` : ""}.` : "",
    `\nConclusões:\n${outcome.conclusions}`,
    outcome.uncertainties.length > 0 ? `\nIncertezas (verificar antes de agir):\n${outcome.uncertainties.map((u) => `- ${u}`).join("\n")}` : "",
    outcome.alternatives.length > 0 ? `\nAlternativas avaliadas:\n${outcome.alternatives.map((a) => `- ${a.name} (custo: ${a.cost}; risco: ${a.risk})`).join("\n")}` : "",
  ].filter(Boolean);
  return { ok: true, tool: "self.research.run", input, output: lines.join("\n").slice(0, 6000), durationMs: Date.now() - start() };
}

/** self.evolution.track — estado REAL da missão rastreada pelo ciclo em andamento. */
export async function runSelfEvolutionTrack(input: string, userId: string): Promise<ToolResult> {
  const production = createProductionEvolutionDeps(userId);
  if (!(await production.cycles.available())) {
    return fail("self.evolution.track", input, "tabela evolution_cycles indisponível (migration 0044 não aplicada?).");
  }
  const running = await production.cycles.latestRunning(userId);
  if (!running) {
    return { ok: true, tool: "self.evolution.track", input, output: "Nenhum ciclo em andamento — nada a acompanhar.", durationMs: Date.now() - start() };
  }
  const tracked = [...running.results].reverse().find((r) => r.missionId);
  if (!tracked?.missionId) {
    return { ok: true, tool: "self.evolution.track", input, output: `Ciclo ${running.id} (passo ${running.step}/${TOTAL_STEPS}) ainda sem missão delegada.`, durationMs: Date.now() - start() };
  }
  const mission = await getMissionStatusReal(userId, tracked.missionId);
  if (!mission) {
    return fail("self.evolution.track", input, `missão ${tracked.missionId} não encontrada no runtime.`);
  }
  const validated = running.results.some((r) => r.status === "executed" && r.detail.startsWith("validação confirmada"));
  const output = [
    `Ciclo ${running.id} (passo ${running.step}/${TOTAL_STEPS}) rastreia a missão ${tracked.missionId}.`,
    `Estado REAL da missão: ${mission.status}/${mission.currentState} — ${mission.evidenceCount} evidência(s), ${mission.errorCount} erro(s).`,
    mission.errors.length > 0 ? `Erros registrados: ${mission.errors.slice(0, 3).join(" | ")}` : "",
    validated ? "Validação do ciclo: CONFIRMADA com evidência." : "Validação do ciclo: pendente — criação de missão não é conclusão de melhoria.",
  ].filter(Boolean).join("\n");
  return { ok: true, tool: "self.evolution.track", input, output: output.slice(0, 6000), durationMs: Date.now() - start() };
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
