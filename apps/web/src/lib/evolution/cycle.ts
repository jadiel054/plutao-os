/**
 * Ciclo de autoavaliação e autoevolução do Nix (16 passos) — driver
 * persistido em `evolution_cycles`, RETOMÁVEL: cada invocação avança até
 * `maxStepsPerRun` passos e grava o passo corrente. O cron chama
 * repetidamente; o ciclo termina entre invocações sem repetir trabalho
 * (dedup de findings por hash + `step` persistido).
 *
 * REGRA CENTRAL (revisão da PR #222): CRIAR UMA MISSÃO NÃO É CONCLUIR UMA
 * MELHORIA. A partir da delegação (passo 7) o ciclo ACOMPANHA a missão real
 * via `getMissionStatus` (status + evidências + erros do runtime):
 *   - passo 8 monitora e SEGURA o ciclo enquanto a missão está em execução;
 *   - passo 9 valida: COMPLETED só conta com evidências > 0 (padrão DoD);
 *   - passo 10 corrige re-delegando COM O ERRO CONCRETO da tentativa
 *     anterior (limite por ciclo + backoff mínimo entre tentativas);
 *   - passo 11 troca para agente alternativo quando a estratégia falhou;
 *   - passo 12 confirma: sem evidência de resultado o ciclo NUNCA fecha
 *     como "succeeded" — termina com estado EXPLÍCITO (blocked, deferred
 *     ou escalated) e justificativa no journal.
 *
 * NADA aqui executa alteração destrutiva: a delegação usa missões duráveis
 * do runtime (dep injetada — produção usa `createMissionRecord` +
 * `enqueueMissionExecutionJob`), que passam pelas garantias existentes
 * (registro de capacidades, gates, autonomy). Escritas no repositório
 * seguem EXCLUSIVAMENTE a tool `github` existente.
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

export const TOTAL_STEPS = 16;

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

/** Estado REAL de uma missão delegada (produção: tabelas missions). */
export type MissionStatusInfo = {
  status: string;
  currentState: string;
  evidenceCount: number;
  /**
   * Array BRUTO do jsonb `missions.evidence`, SEM filtragem nem corte:
   * a validação (evaluateEvidence) precisa enxergar itens inválidos e
   * falhas que um filtro/slice esconderia. Quem valida é evaluateEvidence.
   */
  evidence?: unknown[];
  errorCount: number;
  errors: string[];
  botId: string | null;
  updatedAt: string;
};

export type EvidenceItem = {
  /** Natureza da verificação: "tests", "ci", "build", "lint", "review"… */
  tipo: string;
  resultado: "passed" | "failed";
  runId?: string;
  commit?: string;
  objetivo?: string;
  falhasPendentes?: number;
};

export type EvidenceVerdict = "validated" | "failed" | "unverified";

/** Estrutura obrigatória: sem ela o registro não comprova nada (fail-closed). */
export function isEvidenceItem(value: unknown): value is EvidenceItem {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.tipo === "string" &&
    v.tipo.trim().length > 0 &&
    (v.resultado === "passed" || v.resultado === "failed")
  );
}

/**
 * Formato LEGADO do runtime em `missions.evidence` (ownership.ts parseEvidence):
 * `{id, type, status?, content, source, …}` — registra eventos de ferramenta e
 * não comprova resultado. Item legado NÃO bloqueia a validação por si só
 * (issue #223), MAS falha registrada no formato legado (`tool_error`,
 * `status: error/failed`) NUNCA é escondida: bloqueia o succeeded.
 */
export function isLegacyEvidenceItem(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (isEvidenceItem(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" && typeof v.content === "string";
}

function legacyIndicatesFailure(item: Record<string, unknown>): boolean {
  const type = typeof item.type === "string" ? item.type.trim().toLowerCase() : "";
  const status = typeof item.status === "string" ? item.status.trim().toLowerCase() : "";
  return type.includes("error") || status === "error" || status === "failed";
}

/** Tipos de evidência que REALMENTE comprovam que a melhoria funcionou. */
const VALIDATING_EVIDENCE_TYPES = new Set(["tests", "ci", "build"]);

/**
 * Validação por evidência ESTRUTURADA. Itens no formato LEGADO são filtrados
 * ANTES da validação (não comprovam nem invalidam por si só), mas qualquer
 * `failed`, `falhasPendentes > 0` ou falha registrada no formato legado
 * BLOQUEIA o succeeded; item fora dos dois formatos impede a validação
 * (deferred); e validated EXIGE ao menos um item `tests`/`ci`/`build`
 * passed — registro `note`/`review`/etc. NÃO comprova que a melhoria
 * funcionou.
 */
export function evaluateEvidence(items: readonly unknown[]): {
  verdict: EvidenceVerdict;
  reason: string;
} {
  if (items.length === 0) {
    return { verdict: "unverified", reason: "nenhuma evidência estruturada" };
  }
  const structured = items.filter(isEvidenceItem);
  const legacy = items.filter((i) => !isEvidenceItem(i) && isLegacyEvidenceItem(i));
  const invalid = items.length - structured.length - legacy.length;
  if (invalid > 0) {
    return {
      verdict: "unverified",
      reason: `${invalid} de ${items.length} evidência(s) sem estrutura válida — não comprovam resultado`,
    };
  }
  const blocked = structured.filter(
    (i) =>
      i.resultado === "failed" || (typeof i.falhasPendentes === "number" && i.falhasPendentes > 0)
  );
  const legacyFailed = legacy.filter((i) => legacyIndicatesFailure(i as Record<string, unknown>));
  if (blocked.length > 0 || legacyFailed.length > 0) {
    return {
      verdict: "failed",
      reason: `${blocked.length + legacyFailed.length} evidência(s) com resultado failed ou falhas pendentes`,
    };
  }
  const validating = structured.filter((i) =>
    VALIDATING_EVIDENCE_TYPES.has(i.tipo.trim().toLowerCase())
  );
  if (validating.length === 0) {
    if (structured.length === 0) {
      return {
        verdict: "unverified",
        reason: `apenas ${legacy.length} evidência(s) no formato legado — nenhuma do tipo tests/ci/build; resultado não comprovado`,
      };
    }
    return {
      verdict: "unverified",
      reason: `${structured.length} evidência(s) passed, mas NENHUMA do tipo tests/ci/build — resultado não comprovado`,
    };
  }
  return {
    verdict: "validated",
    reason: `${validating.length} evidência(s) tests/ci/build passed (de ${items.length} no total, ${legacy.length} legada(s) ignorada(s)), sem falhas pendentes`,
  };
}

export type EvolutionDeps = {
  cycles: EvolutionCycleStore;
  repo?: RepoKnowledgeStore | null;
  /** Passo 1 — inventário de capacidades (produção: registry). */
  assessCapabilities?: (userId: string) => Promise<CapabilityAssessment>;
  /** Passo 2 — lacunas reais observadas (produção: repo_knowledge + registry). */
  identifyGaps?: (userId: string) => Promise<RepoGap[]>;
  /** Passo 3 — pesquisa real (produção: pesquisa profunda, lib/evolution/research). */
  research?: (userId: string, topic: string, question: string) => Promise<ResearchOutcome>;
  /** Passo 7/10/11 — delegação de implementação REAL (produção: missão durável). */
  delegateImplementation?: (
    userId: string,
    finding: EvolutionFinding
  ) => Promise<{ ok: true; missionId: string } | { ok: false; reason: string }>;
  /**
   * Passo 8/9 — status REAL da missão no runtime (produção: tabela missions
   * com evidências e erros). Retornar null = missão não encontrada.
   */
  getMissionStatus?: (userId: string, missionId: string) => Promise<MissionStatusInfo | null>;
  /**
   * Passo 11 — agente alternativo quando o executor falhou (produção:
   * diretório de bots ativos, diferente do bot que falhou). null = sem
   * alternativa disponível.
   */
  chooseAlternativeBot?: (
    userId: string,
    failed: { missionId: string; botId: string | null; errors: readonly string[] }
  ) => Promise<{ botId: string } | null>;
  /** Limites de orçamento por invocação. */
  maxStepsPerRun?: number;
  /** Passo 7 — no máximo UMA delegação original por ciclo (proteção contra loops). */
  maxDelegationsPerCycle?: number;
  /** Passo 10 — correções (re-delegações com erro concreto) por ciclo. */
  maxCorrectionsPerCycle?: number;
  /** Passo 11 — tentativas com agente alternativo por ciclo. */
  maxAlternativeAttemptsPerCycle?: number;
  /** Passo 10 — backoff: intervalo mínimo entre correções (ms, desde updatedAt da missão). */
  correctionBackoffMs?: number;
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

type EvolutionCycleTerminal = "succeeded" | "failed" | "superseded" | "blocked" | "deferred" | "escalated";

/** Missão atualmente rastreada pelo ciclo (a delegação mais recente). */
function trackedDelegation(rec: EvolutionCycleRecord): { missionId: string; resultIndex: number } | null {
  let found: { missionId: string; resultIndex: number } | null = null;
  rec.results.forEach((r, idx) => {
    if (r.missionId) found = { missionId: r.missionId, resultIndex: idx };
  });
  return found;
}

function validated(rec: EvolutionCycleRecord): boolean {
  return rec.results.some((r) => r.status === "executed" && r.detail.startsWith("validação confirmada"));
}

function correctionsUsed(rec: EvolutionCycleRecord): number {
  return rec.results.filter((r) => r.missionId && r.detail.startsWith("correção (tentativa")).length;
}

function alternativeAttemptsUsed(rec: EvolutionCycleRecord): number {
  return rec.results.filter((r) => r.missionId && r.detail.startsWith("agente alternativo")).length;
}

function escalated(rec: EvolutionCycleRecord): boolean {
  return rec.decisions.some((d) => d.action === "escalate");
}

function findingWithErrors(
  base: EvolutionFinding,
  missionId: string,
  status: MissionStatusInfo
): EvolutionFinding {
  const errorContext = status.errors.slice(0, 3).join(" | ");
  return {
    ...base,
    detail: `${base.detail} | ERROS REAIS da tentativa anterior (missão ${missionId}, status ${status.status}/${status.currentState}): ${errorContext || "sem detalhes de erro registrados"}`.slice(
      0,
      1200
    ),
  };
}

/** Fecho EXPLÍCITO sem evidência de resultado — nunca "succeeded". */
function terminalWithoutEvidence(
  rec: EvolutionCycleRecord,
  mission: MissionStatusInfo | null
): EvolutionCycleTerminal {
  if (escalated(rec)) return "escalated";
  if (mission && (mission.status === "FAILED" || mission.status === "CANCELLED")) {
    const cause = (mission.errors.join(" ") || "").toLowerCase();
    if (/permission|unauthorized|forbidden|403|401|gate/.test(cause)) return "blocked";
    return "escalated";
  }
  return "deferred";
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
  // Default dá folga para o loop monitorar→validar→corrigir→REmonitorar (as
  // revisitas ao passo 8 não são "passos novos"); quem chama com orçamento
  // (cron) fixa um teto menor e o ciclo é retomado na próxima invocação.
  const maxSteps = Math.max(1, deps.maxStepsPerRun ?? TOTAL_STEPS + 8);
  const now = deps.now ?? (() => new Date());
  const backoffMs = Math.max(0, deps.correctionBackoffMs ?? 0);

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
      } else if (step === 8) {
        // Monitorar a execução REAL. Missão em andamento SEGURA o ciclo aqui.
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const tracked = trackedDelegation(rec2);
        if (!tracked || !deps.getMissionStatus) {
          await deps.cycles.appendResults(userId, rec.id, [
            {
              status: "recorded",
              detail: tracked
                ? "sem getMissionStatus disponível — acompanhamento delegado à supervisão periódica"
                : "sem delegação neste ciclo — monitoramento n/d",
            },
          ]);
        } else {
          const mission = await deps.getMissionStatus(userId, tracked.missionId);
          if (!mission) {
            await deps.cycles.appendResults(userId, rec.id, [
              { status: "failed", detail: `missão rastreada ${tracked.missionId} não encontrada no runtime — impossível validar` },
            ]);
          } else {
            const terminal = ["COMPLETED", "INCONCLUSIVE", "CANCELLED", "FAILED"].includes(mission.status);
            await deps.cycles.appendResults(userId, rec.id, [
              {
                status: "recorded",
                detail: `monitoramento: missão ${tracked.missionId} em ${mission.status}/${mission.currentState} (${mission.evidenceCount} evidência(s), ${mission.errorCount} erro(s))`,
              },
            ]);
            if (!terminal) {
              // Ciclo PERMANECE no passo 8 enquanto houver trabalho em execução.
              await deps.cycles.appendResults(userId, rec.id, [
                { status: "recorded", detail: "ciclo aguarda conclusão da missão — criação de missão não é conclusão de melhoria" },
              ]);
              const after = (await deps.cycles.get(userId, rec.id)) ?? rec2;
              return {
                ok: true,
                cycleId: rec.id,
                status: after.status,
                stepsAdvanced,
                currentStep: after.step,
                report: after.report,
              };
            }
          }
        }
      } else if (step === 9) {
        // Validar: COMPLETED só com evidências RELEVANTES ao objetivo (padrão DoD
        // do runtime). Evidência irrelevante NÃO comprova que a melhoria funcionou.
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const tracked = trackedDelegation(rec2);
        const mission = tracked && deps.getMissionStatus ? await deps.getMissionStatus(userId, tracked.missionId) : null;
        const delegatedDecision = rec2.decisions.find((d) => d.action === "delegate_implementation");
        const delegatedFinding = delegatedDecision?.findingId
          ? rec2.findings.find((f) => f.id === delegatedDecision.findingId)
          : undefined;
        const objective = delegatedFinding
          ? `${delegatedFinding.subject} ${delegatedFinding.detail}`
          : (rec2.findings.find((f) => f.priority === "high")?.subject ?? "");
        const evaluation = mission?.evidence ? evaluateEvidence(mission.evidence) : null;
        if (!tracked) {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "recorded", detail: "passo 9 sem missão rastreada — validação n/d" },
          ]);
        } else if (!mission) {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "failed", detail: "validação impossível: missão não encontrada ou getMissionStatus indisponível" },
          ]);
        } else if (mission.status === "COMPLETED" && evaluation?.verdict === "validated") {
          await deps.cycles.appendResults(userId, rec.id, [
            {
              status: "executed",
              detail: `validação confirmada: missão ${tracked.missionId} COMPLETED — ${evaluation.reason} (objetivo: "${objective.slice(0, 120)}")`,
              missionId: tracked.missionId,
            },
          ]);
        } else if (mission.status === "COMPLETED" && evaluation?.verdict === "failed") {
          await deps.cycles.appendResults(userId, rec.id, [
            {
              status: "failed",
              detail: `NÃO validado: missão ${tracked.missionId} COMPLETED com evidência de FALHA (${evaluation.reason}) — melhoria não funcionou; nunca será tratada como succeeded`,
              missionId: tracked.missionId,
            },
          ]);
          await deps.cycles.appendDecisions(userId, rec.id, [
            {
              action: "defer",
              justification: `evidências estruturadas registram falha/falhas pendentes — melhoria NÃO confirmada; ciclo termina adiado com justificativa`,
            },
          ]);
        } else if (mission.status === "COMPLETED" || mission.status === "INCONCLUSIVE") {
          await deps.cycles.appendResults(userId, rec.id, [
            {
              status: "failed",
              detail: `NÃO validado: missão ${tracked.missionId} terminou ${mission.status} sem evidência ESTRUTURADA válida (${evaluation?.reason ?? "sem evidências"}) — padrão DoD exige evidência estruturada`,
              missionId: tracked.missionId,
            },
          ]);
          await deps.cycles.appendDecisions(userId, rec.id, [
            {
              action: "defer",
              justification: `missão encerrou sem evidência verificável — melhoria NÃO confirmada; ciclo termina adiado com justificativa`,
            },
          ]);
        } else {
          await deps.cycles.appendResults(userId, rec.id, [
            {
              status: "failed",
              detail: `validação FALHOU: missão ${tracked.missionId} terminou ${mission.status} com ${mission.errorCount} erro(s): ${mission.errors.slice(0, 3).join(" | ")}`,
              missionId: tracked.missionId,
            },
          ]);
        }
      } else if (step === 10) {
        // Corrigir: re-delegar COM O ERRO CONCRETO, limitado e com backoff.
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const tracked = trackedDelegation(rec2);
        const mission = tracked && deps.getMissionStatus ? await deps.getMissionStatus(userId, tracked.missionId) : null;
        const failed = Boolean(mission && (mission.status === "FAILED" || mission.status === "CANCELLED"));
        if (!tracked || !failed || validated(rec2)) {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "recorded", detail: tracked ? "passo 10 sem falha a corrigir" : "passo 10 sem missão rastreada" },
          ]);
        } else if (correctionsUsed(rec2) >= Math.max(0, deps.maxCorrectionsPerCycle ?? 1)) {
          await deps.cycles.appendDecisions(userId, rec.id, [
            {
              action: "escalate",
              justification: `limite de correções deste ciclo atingido (${correctionsUsed(rec2)}) sem validação — escalado para reavaliação de estratégia`,
            },
          ]);
        } else if (mission && backoffMs > 0 && now().getTime() - new Date(mission.updatedAt).getTime() < backoffMs) {
          // Backoff: a missão acabou de falhar — aguardar antes de re-delegar.
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "recorded", detail: "backoff de correção: falha muito recente — re-delegação adiada para a próxima invocação" },
          ]);
          const after = (await deps.cycles.get(userId, rec.id)) ?? rec2;
          return {
            ok: true,
            cycleId: rec.id,
            status: after.status,
            stepsAdvanced,
            currentStep: after.step,
            report: after.report,
          };
        } else {
          const top = pickTopFinding(rec2.findings, "high") ?? pickTopFinding(rec2.findings);
          const attempt = correctionsUsed(rec2) + 1;
          if (top && deps.delegateImplementation && mission) {
            const outcome = await deps.delegateImplementation(userId, findingWithErrors(top, tracked.missionId, mission));
            if (outcome.ok) {
              await deps.cycles.appendResults(userId, rec.id, [
                {
                  status: "executed",
                  detail: `correção (tentativa ${attempt}) delegada com o erro concreto da missão ${tracked.missionId} no contexto`,
                  missionId: outcome.missionId,
                },
              ]);
              await deps.cycles.setReport(userId, rec.id, rec2.report ?? "", outcome.missionId);
              // A nova missão volta a ser monitorada/validada (passo 8) —
              // correção sem revalidação não é conclusão de melhoria.
              await deps.cycles.setStep(userId, rec.id, 8);
              stepsAdvanced++;
              rec = { ...rec, step: 8 };
              continue;
            } else {
              await deps.cycles.appendResults(userId, rec.id, [
                { status: "failed", detail: `correção recusada pelo runtime: ${outcome.reason}` },
              ]);
              await deps.cycles.appendDecisions(userId, rec.id, [
                { action: "escalate", justification: `correção não pôde ser criada: ${outcome.reason}` },
              ]);
            }
          } else {
            await deps.cycles.appendDecisions(userId, rec.id, [
              { action: "escalate", justification: "sem finding/delegação disponível para correção com contexto — escalado" },
            ]);
          }
        }
      } else if (step === 11) {
        // Re-estratégia: trocar de agente quando as correções não bastaram.
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const tracked = trackedDelegation(rec2);
        const mission = tracked && deps.getMissionStatus ? await deps.getMissionStatus(userId, tracked.missionId) : null;
        const failed = Boolean(mission && (mission.status === "FAILED" || mission.status === "CANCELLED"));
        if (!tracked || !failed || validated(rec2)) {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "recorded", detail: tracked ? "passo 11 sem troca de agente necessária" : "passo 11 sem missão rastreada" },
          ]);
        } else if (alternativeAttemptsUsed(rec2) >= Math.max(0, deps.maxAlternativeAttemptsPerCycle ?? 1)) {
          await deps.cycles.appendDecisions(userId, rec.id, [
            {
              action: "escalate",
              justification: "agente alternativo já tentado sem sucesso — escalado para revisão humana/estratégica",
            },
          ]);
        } else {
          const alt = deps.chooseAlternativeBot
            ? await deps.chooseAlternativeBot(userId, {
                missionId: tracked.missionId,
                botId: mission?.botId ?? null,
                errors: mission?.errors ?? [],
              })
            : null;
          if (!alt) {
            await deps.cycles.appendDecisions(userId, rec.id, [
              { action: "escalate", justification: "nenhum agente alternativo disponível para a tarefa — escalado" },
            ]);
          } else {
            const top = pickTopFinding(rec2.findings, "high") ?? pickTopFinding(rec2.findings);
            if (top && deps.delegateImplementation && mission) {
              const outcome = await deps.delegateImplementation(userId, findingWithErrors(top, tracked.missionId, mission));
              if (outcome.ok) {
                await deps.cycles.appendResults(userId, rec.id, [
                  {
                    status: "executed",
                    detail: `agente alternativo (${alt.botId}) assumiu com o erro concreto da missão ${tracked.missionId}`,
                    missionId: outcome.missionId,
                  },
                ]);
                await deps.cycles.setReport(userId, rec.id, rec2.report ?? "", outcome.missionId);
                // Novo executor volta ao monitoramento/validação (passo 8).
                await deps.cycles.setStep(userId, rec.id, 8);
                stepsAdvanced++;
                rec = { ...rec, step: 8 };
                continue;
              } else {
                await deps.cycles.appendDecisions(userId, rec.id, [
                  { action: "escalate", justification: `delegação ao agente alternativo recusada: ${outcome.reason}` },
                ]);
              }
            } else {
              await deps.cycles.appendDecisions(userId, rec.id, [
                { action: "escalate", justification: "agente alternativo escolhido, mas sem finding/delegação possível — escalado" },
              ]);
            }
          }
        }
      } else if (step === 12) {
        // Confirmar resultado: sem evidência, fecho EXPLÍCITO (nunca succeeded).
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const tracked = trackedDelegation(rec2);
        if (!tracked) {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "recorded", detail: "passo 12: nada delegado neste ciclo — nada a confirmar" },
          ]);
        } else if (validated(rec2)) {
          await deps.cycles.appendResults(userId, rec.id, [
            { status: "executed", detail: `resultado CONFIRMADO com evidência: melhoria da missão ${tracked.missionId} validada` },
          ]);
        } else {
          const mission = deps.getMissionStatus ? await deps.getMissionStatus(userId, tracked.missionId) : null;
          const terminal = terminalWithoutEvidence(rec2, mission);
          const report = buildCycleReport(toReportInput({ ...rec2, status: terminal }));
          await deps.cycles.appendResults(userId, rec.id, [
            {
              status: "failed",
              detail: `ciclo encerrado como ${terminal.toUpperCase()}: melhoria delegada (${tracked.missionId}) sem evidência de resultado — justificativa no journal`,
            },
          ]);
          await deps.cycles.setReport(userId, rec.id, report);
          await deps.cycles.finish(userId, rec.id, terminal);
          return {
            ok: true,
            cycleId: rec.id,
            status: terminal,
            stepsAdvanced: stepsAdvanced + 1,
            currentStep: TOTAL_STEPS,
            report,
          };
        }
      } else if (step === 13) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        await deps.cycles.appendResults(userId, rec.id, [
          {
            status: "recorded",
            detail: `conhecimento atualizado: ${rec2.findings.length} finding(s) e ${rec2.decisions.length} decisão(ões) persistidos no journal do ciclo`,
          },
        ]);
      } else if (step === 14) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const learned = rec2.decisions.filter((d) => d.action === "delegate_implementation").length;
        await deps.cycles.appendResults(userId, rec.id, [
          {
            status: "recorded",
            detail: `aprendizado registrado: ${learned} implementação(ões) planejada(s) nesta iteração — dedup por hash evita retrabalho`,
          },
        ]);
      } else if (step === 15) {
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const actionable = rec2.findings.filter((f) => f.priority === "high").length;
        await deps.cycles.appendResults(userId, rec.id, [
          {
            status: "recorded",
            detail: `reavaliação de capacidade: ${actionable} finding(s) de prioridade alta restantes — próxima iteração parte deles`,
          },
        ]);
      } else {
        // passo 16 — fechar o ciclo: succeeded SÓ com evidência de resultado.
        const rec2 = (await deps.cycles.get(userId, rec.id)) ?? rec;
        const tracked = trackedDelegation(rec2);
        const closable = !tracked || validated(rec2);
        const finalStatus: EvolutionCycleTerminal = closable ? "succeeded" : terminalWithoutEvidence(rec2, null);
        const report = buildCycleReport(toReportInput({ ...rec2, status: finalStatus }));
        await deps.cycles.setReport(userId, rec.id, report);
        await deps.cycles.finish(userId, rec.id, finalStatus);
        return {
          ok: true,
          cycleId: rec.id,
          status: finalStatus,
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
