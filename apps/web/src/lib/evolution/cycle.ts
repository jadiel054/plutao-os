/**
 * Ciclo de autoavaliação e autoevolução do Nix (12 passos) — driver
 * persistido em `evolution_cycles`, RETOMÁVEL: cada invocação avança até
 * `maxStepsPerRun` passos e grava o passo corrente. O cron chama repetidamente;
 * o ciclo termina entre invocações sem repetir trabalho (dedup de findings
 * por hash + `step` persistido).
 *
 * NADA aqui executa alteração destrutiva: o passo 7 delega trabalho REAL
 * via missão durável do runtime (dep injetada — produção usa
 * `createMissionRecord` + `enqueueMissionExecutionJob`), que passa pelas
 * garantias existentes (registro de capacidades, gates, autonomy).
 * Escritas no repositório seguem EXCLUSIVAMENTE a tool `github` existente.
 *
 * Todas as dependências são injetadas — testes determinísticos sem rede,
 * sem banco e sem modelo.
 */

import type { RepoKnowledgeStore } from "@/lib/selfknowledge/repoStore";
import {
  persistResearchOutcome,
  type ResearchOutcome,
} from "./research";
import {
  buildCycleReport,
  type CycleReportInput,
} from "./report";
import type {
  EvolutionCycleRecord,
  EvolutionCycleStore,
  EvolutionDecision,
  EvolutionFinding,
} from "./cycleStore";

export const TOTAL_STEPS = 12;

export type CapabilityAssessment = {
  capabilityIds: readonly string[];
  missingOrStub: readonly string[];
};

export type RepoGap = {
  subject: string;
  detail: string;
  evidence: string[];
  priority: "low" | "medium" | "high";
  kind: EvolutionFinding["kind"];
};

export type EvolutionDeps = {
  cycles: EvolutionCycleStore;
  repo?: RepoKnowledgeStore | null;
  /** Passo 1 — inventário de capacidades (produção: registry). */
  assessCapabilities?: (userId: string) => Promise<CapabilityAssessment>;
  /** Passo 2 — lacunas reais observadas (produção: repo_knowledge + registry). */
  identifyGaps?: (userId: string) => Promise<RepoGap[]>;
  /** Passo 3 — pesquisa real (produção: lib/evolution/research). */
  research?: (userId: string, topic: string, question: string) => Promise<ResearchOutcome>;
  /** Passo 7 — delegação de implementação REAL (produção: missão durável). */
  delegateImplementation?: (
    userId: string,
    finding: EvolutionFinding
  ) => Promise<{ ok: true; missionId: string } | { ok: false; reason: string }>;
  /** Limites de orçamento por invocação. */
  maxStepsPerRun?: number;
  /** Passo 7 — no máximo UMA delegação por ciclo (proteção contra loops). */
  maxDelegationsPerCycle?: number;
  now?: () => Date;
};

export type AdvanceOutcome = {
  ok: true;
  cycleId: string;
  status: EvolutionCycleRecord["status"];
  stepsAdvanced: number;
  currentStep: number;
  report: string | null;
} | {
  ok: false;
  error: string;
  code: "STORE_UNAVAILABLE" | "NO_RUNNING_CYCLE" | "CYCLE_ERROR";
};

function toReportInput(rec: EvolutionCycleRecord): CycleReportInput {
  return {
    cycleId: rec.id,
    startedAt: rec.startedAt,
    completedAt: rec.completedAt,
    status: rec.status,
    findings: rec.findings,
    decisions: rec.decisions,
    results: rec.results,
    missionId: rec.missionId,
  };
}

/**
 * Executa o ciclo a partir do passo corrente. Cria ciclo se não houver um
 * em andamento. Idempotente entre invocações via `step` persistido.
 */
export async function advanceEvolutionCycle(
  userId: string,
  opts: { deps: EvolutionDeps; trigger?: string; baseHeadSha?: string | null }
): Promise<AdvanceOutcome> {
  const deps = opts.deps;
  const maxSteps = Math.max(1, Math.min(TOTAL_STEPS, deps.maxStepsPerRun ?? TOTAL_STEPS));

  try {
    if (!(await deps.cycles.available())) {
      return { ok: false, code: "STORE_UNAVAILABLE", error: "tabela evolution_cycles indisponível (migration 0044 não aplicada?) — ciclo recusado (fail-closed)" };
    }

    let rec = await deps.cycles.latestRunning(userId);
    if (!rec) {
      rec = await deps.cycles.create(userId, { trigger: opts.trigger ?? "cron", baseHeadSha: opts.baseHeadSha ?? null });
    }

    let stepsAdvanced = 0;
    while (rec.step <= TOTAL_STEPS && stepsAdvanced < maxSteps) {
      const step: number = rec.step;

      if (step === 1) {
        const assessment =
          (await deps.assessCapabilities?.(userId)) ?? { capabilityIds: [], missingOrStub: [] };
        await deps.cycles.appendResults(userId, rec.id, [
          {
            status: "recorded",
            detail: `capacidades avaliadas: ${assessment.capabilityIds.length} registradas, ${assessment.missingOrStub.length} ausentes/incompletas`,
          },
        ]);
        await deps.cycles.appendFindings(
          userId,
          rec.id,
          assessment.missingOrStub.slice(0, 10).map((subject) => ({
            kind: "gap" as const,
            subject,
            detail: `capacidade ausente ou incompleta detectada na avaliação do passo 1: ${subject}`,
            evidence: ["registry"],
            priority: "medium" as const,
          }))
        );
      } else if (step === 2) {
        const gaps = (await deps.identifyGaps?.(userId)) ?? [];
        await deps.cycles.appendFindings(
          userId,
          rec.id,
          gaps.map((g) => ({
            kind: g.kind,
            subject: g.subject,
            detail: g.detail,
            evidence: g.evidence,
            priority: g.priority,
          }))
        );
      } else if (step === 3) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const target = pickTopFinding(rec2.findings);
        if (target && deps.research) {
          const outcome = await deps.research(userId, target.subject, target.detail);
          await persistResearchOutcome({ userId, cycles: deps.cycles, cycleId: rec.id, outcome });
        } else {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "recorded", detail: "passo 3 sem finding elegível ou pesquisa desabilitada — nada a pesquisar" },
          ]);
        }
      } else if (step === 4) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const decisions: Omit<EvolutionDecision, "id" | "createdAt">[] = rec2.findings
          .filter((f) => f.kind === "opportunity")
          .slice(0, 5)
          .map((f) => ({
            findingId: f.id,
            action: "research" as const,
            justification: `custo/benefício: evidências ${f.evidence.length}, prioridade ${f.priority} — pesquisar antes de decidir substituição`,
          }));
        await deps.cycles.appendDecisions(userId, rec.id, decisions);
      } else if (step === 5) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const top = pickTopFinding(rec2.findings);
        if (top) {
          await deps.cycles.appendDecisions(userId, rec.id, [
            {
              findingId: top.id,
              action: "plan_improvement",
              justification: `prioridade selecionada (${top.priority}): ${top.subject}`,
            },
          ]);
        }
      } else if (step === 6) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const top = pickTopFinding(rec2.findings, "high");
        if (top) {
          await deps.cycles.appendDecisions(userId, rec.id, [
            {
              findingId: top.id,
              action: "delegate_implementation",
              justification: `plano: isolar em branch/PR, testes obrigatórios, rollback natural via PR — deriving from "${top.subject}"`,
            },
          ]);
        }
      } else if (step === 7) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const alreadyDelegated = rec2.results.some((r) => r.missionId);
        const plannedDelegations = rec2.decisions.filter((d) => d.action === "delegate_implementation").length;
        const budget = deps.maxDelegationsPerCycle ?? 1;
        const top = pickTopFinding(rec2.findings, "high");
        if (top && !alreadyDelegated && plannedDelegations >= 1 && budget >= 1 && deps.delegateImplementation) {
          const outcome = await deps.delegateImplementation(userId, top);
          if (outcome.ok) {
            await deps.cycles.appendResults(userId, rec.id, [
              {
                decisionId: undefined,
                status: "executed",
                detail: `implementação delegada a missão durável do runtime (isolamento + testes + gates existentes)`,
                missionId: outcome.missionId,
              },
            ]);
            await deps.cycles.setReport(userId, rec.id, rec2.report ?? "", outcome.missionId);
          } else {
            await deps.cycles.appendResults(userId, rec.id, [
              { decisionId: undefined, status: "failed", detail: `delegação recusada: ${outcome.reason}` },
            ]);
            await deps.cycles.appendDecisions(userId, rec.id, [
              { findingId: top.id, action: "defer", justification: `delegação não pôde ser criada: ${outcome.reason} — retomar no próximo ciclo` },
            ]);
          }
        } else if (!top) {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "recorded", detail: "passo 7 sem finding de prioridade alta — nenhuma implementação necessária neste ciclo" },
          ]);
        } else {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "recorded", detail: "passo 7 sem orçamento de delegação neste ciclo (proteção contra loops)" },
          ]);
        }
      } else if (step === 8 || step === 9) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const delegation = rec2.results.find((r) => r.missionId);
        await deps.cycles.appendResults(userId, rec.id, [
          {
            status: delegation ? "recorded" : "recorded",
            detail: delegation
              ? `validação é responsabilidade da missão ${delegation.missionId} (CI + testes do runtime); ciclo registra a obrigação e monitora via supervisão`
              : "sem delegação neste ciclo — validação contínua é feita pela supervisão de missões",
          },
        ]);
      } else if (step === 10) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        await deps.cycles.appendResults(userId, rec.id, [
          {
            status: "recorded",
            detail: `aprendizado registrado: ${rec2.findings.length} finding(s), ${rec2.decisions.length} decisão(ões) no journal do ciclo`,
          },
        ]);
      } else if (step === 11) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const actionable = rec2.findings.filter((f) => f.priority === "high").length;
        await deps.cycles.appendResults(userId, rec.id, [
          {
            status: "recorded",
            detail: `reavaliação: ${actionable} finding(s) de prioridade alta restantes — próxima iteração parte deles (dedup por hash evita retrabalho)`,
          },
        ]);
      } else {
        // passo 12 — fechar o ciclo com relatório consolidado.
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const report = buildCycleReport(toReportInput({ ...rec2, status: "succeeded" }));
        await deps.cycles.setReport(userId, rec.id, report);
        await deps.cycles.finish(userId, rec.id, "succeeded");
        return {
          ok: true,
          cycleId: rec.id,
          status: "succeeded",
          stepsAdvanced: stepsAdvanced + 1,
          currentStep: TOTAL_STEPS,
          report,
        };
      }

      await deps.cycles.setStep(userId, rec.id, step + 1);
      stepsAdvanced++;
      rec = { ...rec, step: step + 1 };
    }

    const after = (await deps.cycles.get(userId, rec.id)) ?? rec;
    return {
      ok: true,
      cycleId: rec.id,
      status: after.status,
      stepsAdvanced,
      currentStep: after.step,
      report: after.report,
    };
  } catch (err) {
    return {
      ok: false,
      code: "CYCLE_ERROR",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Seleciona o finding mais urgente (high → medium → low; ordem estável). */
export function pickTopFinding(
  findings: readonly EvolutionFinding[],
  minPriority?: "high" | "medium" | "low"
): EvolutionFinding | null {
  const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const min = minPriority ? rank[minPriority] : 2;
  const eligible = findings
    .filter((f) => rank[f.priority] <= min)
    .slice()
    .sort((a, b) => rank[a.priority] - rank[b.priority] || a.createdAt.localeCompare(b.createdAt));
  return eligible[0] ?? null;
}
