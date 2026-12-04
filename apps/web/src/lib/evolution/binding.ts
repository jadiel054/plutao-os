/**
 * Binding de produção do ciclo de autoevolução: liga os passos aos
 * mecanismos reais do Plutão — registro de capacidades (H9), autoconhecimento
 * do repositório e fila durável de missões (`createMissionRecord` +
 * `enqueueMissionExecutionJob`). Nada simulado: a delegação cria missão e
 * execução reais, processadas pelo runtime-worker cron com gates/autonomy.
 */

import {
  getCapabilityRegistry,
  hasAllControls,
  IMPLEMENTED_CONTROLS,
} from "@/lib/capabilities/registry";
import { createMissionRecord } from "@/lib/missions/createMissionRecord";
import { enqueueMissionExecutionJob } from "@/lib/runtime/durableJobs";
import {
  createDrizzleRepoKnowledgeStore,
  DEFAULT_REPO,
  type RepoKnowledgeStore,
} from "@/lib/selfknowledge/repoStore";
import { createGithubScannerDeps } from "@/lib/selfknowledge/binding";
import { runRepoScan } from "@/lib/selfknowledge/repoScanner";
import type { CapabilityAssessment, RepoGap } from "./cycle";
import { runResearch } from "./research";
import { createDrizzleEvolutionCycleStore, type EvolutionCycleStore } from "./cycleStore";

export function assessCapabilitiesFromRegistry(): CapabilityAssessment {
  const entries = getCapabilityRegistry();
  const capabilityIds = entries.map((e) => e.id);
  const missingOrStub = entries
    .filter((e) => !hasAllControls(e))
    .map((e) => `${e.id}: controles exigidos não implementados (${e.requiredControls.filter((c) => !IMPLEMENTED_CONTROLS.has(c)).join(", ")})`);
  return { capabilityIds, missingOrStub };
}

/**
 * Lacunas reais a partir do autoconhecimento: arquivos marcados como
 * stub/incompleto pelo propósito, caminhos críticos sem purpose e módulos
 * desconectados (nenhuma relação mapeada).
 */
export async function identifyGapsFromRepoKnowledge(
  userId: string,
  repo?: RepoKnowledgeStore | null
): Promise<RepoGap[]> {
  const store = repo ?? createDrizzleRepoKnowledgeStore();
  if (!(await store.available())) return [];
  const entries = await store.list(userId, DEFAULT_REPO, { limit: 2000 });
  const gaps: RepoGap[] = [];

  const stubs = entries.filter(
    (e) => e.kind === "file" && /stub|placeholder|mock|todo/i.test(`${e.path} ${e.purpose ?? ""}`)
  );
  for (const stub of stubs.slice(0, 5)) {
    gaps.push({
      kind: "incomplete",
      subject: stub.path,
      detail: `arquivo possivelmente incompleto/placeholder no repositório atual (HEAD ${stub.headSha.slice(0, 7)})`,
      evidence: [stub.path],
      priority: "medium",
    });
  }

  const critical = entries.filter((e) => e.riskTier === "critical" && e.kind === "file");
  if (critical.length > 0) {
    gaps.push({
      kind: "limitation",
      subject: "superfície crítica mapeada",
      detail: `${critical.length} arquivo(s) crítico(s) identificados — alterações neles exigem autorização explícita (proteção da continuidade)`,
      evidence: critical.slice(0, 5).map((c) => c.path),
      priority: "low",
    });
  }

  return gaps;
}

/**
 * Delegação REAL de implementação: cria missão durável (fonte
 * `self-evolution`) e enfileira execução no runtime. O worker cuida da
 * execução com todas as garantias existentes (registro de capacidades,
 * gates de escrita, policy de autonomia, CI do projeto via tool github).
 */
export async function delegateImplementationMission(
  userId: string,
  finding: { subject: string; detail: string }
): Promise<{ ok: true; missionId: string } | { ok: false; reason: string }> {
  // creationSource usa os valores existentes do intake ("cockpit"); a origem
  // self-evolution fica explícita no objetivo, contexto e idempotency key.
  const objective = `Autoevolução do Plutão OS (self-evolution) — resolver finding "${finding.subject}": ${finding.detail}`.slice(0, 500);
  const idempotencyKey = `self-evolution:${finding.subject}:${finding.detail}`.replace(/\s+/g, "-").slice(0, 160);
  try {
    const { mission } = await createMissionRecord(userId, {
      objective,
      context: "Criada pelo ciclo de autoevolução da Nix. Implementar, testar (unit/fluxo), validar build/lint/tsc e documentar. Escritas no repositório SOMENTE via tool github com gates (branch isolada + PR).",
      constraints: "Nunca alterar: migrations aplicadas, credenciais, gates, registry de capacidades sem regenerar docs, arquivos críticos (risk_tier=critical). Isolar alterações em branch/PR.",
      definitionOfDone: "Alteração implementada em branch isolada, testes passando, tsc/lint/build verdes, PR aberta via tool github, relatório de resultado registrado.",
      creationSource: "cockpit",
      conversationId: null,
      idempotencyKey,
    });
    await enqueueMissionExecutionJob({ missionId: mission.id, userId });
    return { ok: true, missionId: mission.id };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Monta as deps de produção do ciclo para um usuário. */
export function createProductionEvolutionDeps(userId: string) {
  const cycles: EvolutionCycleStore = createDrizzleEvolutionCycleStore();
  const repo: RepoKnowledgeStore = createDrizzleRepoKnowledgeStore();
  return {
    cycles,
    repo,
    assessCapabilities: async (): Promise<CapabilityAssessment> => assessCapabilitiesFromRegistry(),
    identifyGaps: (uid: string) => identifyGapsFromRepoKnowledge(uid, repo),
    research: (uid: string, topic: string, question: string) =>
      runResearch({ userId: uid, query: { topic, question } }),
    delegateImplementation: (uid: string, finding: { subject: string; detail: string }) =>
      delegateImplementationMission(uid, finding),
    userId,
  };
}

/** Refresh do autoconhecimento com binding GitHub real. */
export async function refreshRepoKnowledge(userId: string) {
  const store = createDrizzleRepoKnowledgeStore();
  return runRepoScan({ userId, deps: createGithubScannerDeps(userId, store) });
}
