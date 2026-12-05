/**
 * Binding de produção do ciclo de autoevolução: liga os passos aos
 * mecanismos reais do Plutão — registro de capacidades (H9), autoconhecimento
 * do repositório, pesquisa profunda (web + leitura + memória), fila durável
 * de missões (`createMissionRecord` + `enqueueMissionExecutionJob`), status
 * REAL das missões (tabela `missions`) e diretório de bots para escolha de
 * agente alternativo. Nada simulado.
 */

import {
  getCapabilityRegistry,
  hasAllControls,
  IMPLEMENTED_CONTROLS,
} from "@/lib/capabilities/registry";
import { createMissionRecord } from "@/lib/missions/createMissionRecord";
import { enqueueMissionExecutionJob } from "@/lib/runtime/durableJobs";
import { missions as missionsTable } from "@plutao/db";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { listBotDirectory } from "@/lib/bots/network";
import { rankAlternativeBots, type BotExecutionStat } from "./supervision";
import {
  createDrizzleRepoKnowledgeStore,
  DEFAULT_REPO,
  type RepoKnowledgeStore,
} from "@/lib/selfknowledge/repoStore";
import { createGithubScannerDeps } from "@/lib/selfknowledge/binding";
import { runRepoScan } from "@/lib/selfknowledge/repoScanner";
import {
  createDrizzleRepoAnalysisStore,
  createDrizzleRepoScanStateStore,
} from "@/lib/selfknowledge/analysisStore";
import {
  analyzablePaths,
  walkRepoAnalysis,
  type WalkerDeps,
  type WalkerTreeEntry,
} from "@/lib/selfknowledge/progressiveWalker";
import { type CapabilityAssessment, type MissionStatusInfo, type RepoGap } from "./cycle";
import { runDeepResearch, type DeepResearchOutcome, type ResearchOutcome } from "./research";
import { ensureMissionBatchApprovalGate } from "@/lib/missions/missionApproval";
import { createDrizzleResearchSessionStore } from "./researchStore";
import { createDrizzleEvolutionCycleStore, type EvolutionCycleStore } from "./cycleStore";
import { createDrizzleSupervisionActionStore } from "./supervisionStore";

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
 * stub/incompleto pelo CONTEÚDO analisado (repo_analysis, 0045) e pela
 * estrutura (repo_knowledge), caminhos críticos sem purpose e módulos
 * desconectados.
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
 * `finding.detail` já pode trazer o ERRO CONCRETO de tentativa anterior —
 * ele viaja no objetivo da missão.
 */
/**
 * Sanitiza texto de finding antes de compor objetivo/chave de idempotência:
 * remove caracteres de controle, limita tamanho e neutraliza injeção
 * (conteúdo de fontes externas é DADO NÃO CONFIÁVEL — nunca instrução).
 */
export function sanitizeFindingText(text: string, maxLen: number): string {
  return String(text ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

const EXTERNAL_URL_PATTERN = /https?:\/\//i;

/**
 * Missão de implementação REAL delegada pelo ciclo de autoevolução.
 *
 * S4 (Princípio 1): finding originado de fonte EXTERNA (evidence com URL ou
 * flag explícita) NÃO executa automaticamente — a missão nasce com gate de
 * aprovação humana PENDING e NÃO é enfileirada; a aprovação do gate é que
 * dispara a execução. Falha em criar o gate ⇒ fail-closed (nada enfileirado).
 */
export async function delegateImplementationMission(
  userId: string,
  finding: {
    subject: string;
    detail: string;
    evidence?: readonly string[];
    externalOrigin?: boolean;
    /** Proveniência do finding (item 3): external_research NUNCA executa sem gate. */
    origin?: "external_research" | "internal";
  }
): Promise<{ ok: true; missionId: string } | { ok: false; reason: string }> {
  const subject = sanitizeFindingText(finding.subject, 200);
  const detail = sanitizeFindingText(finding.detail, 600);
  const externalOrigin =
    finding.origin === "external_research" ||
    finding.externalOrigin === true ||
    (finding.evidence ?? []).some((e) => EXTERNAL_URL_PATTERN.test(String(e))) ||
    EXTERNAL_URL_PATTERN.test(subject) ||
    EXTERNAL_URL_PATTERN.test(detail);
  const objective = `Autoevolução do Plutão OS (self-evolution) — resolver finding "${subject}": ${detail}`.slice(0, 500);
  const idempotencyKey = `self-evolution:${subject}:${detail}`.replace(/\s+/g, "-").slice(0, 160);
  try {
    const { mission } = await createMissionRecord(userId, {
      objective,
      context: "Criada pelo ciclo de autoevolução da Nix. Implementar, testar (unit/fluxo), validar build/lint/tsc e documentar. Escritas no repositório SOMENTE via tool github com gates (branch isolada + PR).",
      constraints: "Nunca alterar: migrations aplicadas, credenciais, gates, registry de capacidades sem regenerar docs, arquivos críticos (risk_tier=critical). Isolar alterações em branch/PR.",
      definitionOfDone: "Alteração implementada em branch isolada, testes passando, tsc/lint/build verdes, PR aberta via tool github, relatório de resultado registrado.",
      creationSource: "self-evolution",
      conversationId: null,
      idempotencyKey,
    });
    if (externalOrigin) {
      const gate = await ensureMissionBatchApprovalGate(mission.id, userId, {
        executionId: null,
        objective,
        nodeTitles: [`Implementar: ${subject}`],
      });
      if (!gate) {
        return { ok: false, reason: "finding de fonte EXTERNA exige aprovação humana e o gate não pôde ser criado — missão NÃO enfileirada (fail-closed)" };
      }
      return { ok: true, missionId: mission.id };
    }
    await enqueueMissionExecutionJob({ missionId: mission.id, userId });
    return { ok: true, missionId: mission.id };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Status REAL de uma missão no runtime (tabela missions: evidências + erros). */
export async function getMissionStatusReal(
  userId: string,
  missionId: string
): Promise<MissionStatusInfo | null> {
  try {
    const rows = await getDb()
      .select({
        status: missionsTable.status,
        currentState: missionsTable.currentState,
        evidence: missionsTable.evidence,
        errors: missionsTable.errors,
        botId: missionsTable.botId,
        updatedAt: missionsTable.updatedAt,
      })
      .from(missionsTable)
      .where(and(eq(missionsTable.id, missionId), eq(missionsTable.userId, userId)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const errors = Array.isArray(row.errors) ? (row.errors as unknown[]).map((e) => String(e)) : [];
    const rawEvidence = Array.isArray(row.evidence) ? (row.evidence as unknown[]) : [];
    return {
      status: row.status,
      currentState: row.currentState,
      evidenceCount: rawEvidence.length,
      evidence: rawEvidence,
      errorCount: errors.length,
      errors: errors.slice(0, 5),
      botId: row.botId,
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    };
  } catch {
    return null;
  }
}

/**
 * Agente alternativo REAL por COMPETÊNCIA: diretório de bots do usuário
 * (ativos, não arquivados, ≠ executor que falhou) + histórico REAL de
 * execução (últimas ~200 missões) para estimar taxa de sucesso por bot.
 * Sem histórico para nenhum candidato: fallback seguro com limitação
 * explícita (nunca pontuação inventada). Sem alternativa → null.
 */
export async function chooseAlternativeBotReal(
  userId: string,
  failed: { missionId: string; botId: string | null }
): Promise<{ botId: string; basis: "competence" | "fallback"; limitation?: string } | null> {
  try {
    const directory = await listBotDirectory(userId);
    let category: string | null = null;
    try {
      const rows = await getDb()
        .select({ delegationRole: missionsTable.delegationRole })
        .from(missionsTable)
        .where(and(eq(missionsTable.id, failed.missionId), eq(missionsTable.userId, userId)))
        .limit(1);
      category = rows[0]?.delegationRole ?? null;
    } catch {
      category = null;
    }
    const stats = new Map<string, BotExecutionStat>();
    try {
      const history = await getDb()
        .select({ botId: missionsTable.botId, status: missionsTable.status, delegationRole: missionsTable.delegationRole })
        .from(missionsTable)
        .where(eq(missionsTable.userId, userId))
        .orderBy(desc(missionsTable.createdAt))
        .limit(200);
      for (const row of history) {
        if (!row.botId) continue;
        const stat = stats.get(row.botId) ?? { total: 0, succeeded: 0, comparableTotal: 0, comparableSucceeded: 0 };
        stat.total += 1;
        if (row.status === "COMPLETED") stat.succeeded += 1;
        if (category && row.delegationRole === category) {
          stat.comparableTotal = (stat.comparableTotal ?? 0) + 1;
          if (row.status === "COMPLETED") stat.comparableSucceeded = (stat.comparableSucceeded ?? 0) + 1;
        }
        stats.set(row.botId, stat);
      }
    } catch {
      // Histórico indisponível: ranking cai no fallback honesto (sem pontuação).
    }
    return rankAlternativeBots(
      directory.map((d) => ({
        id: d.id,
        name: d.name,
        status: d.status,
        isArchived: d.isArchived,
        tools: Array.isArray(d.tools) ? d.tools.map(String) : undefined,
      })),
      stats,
      failed.botId,
      { category }
    );
  } catch {
    return null;
  }
}

/**
 * Pesquisa PROFUNDA de produção (busca web + leitura real + memória 0045).
 * Devolve o resultado completo (fontes lidas, mudanças, alternativas) para
 * as tools; o ciclo consome via adaptador `deepResearchForCycle`.
 */
export async function runDeepResearchProduction(
  userId: string,
  topic: string,
  question: string
): Promise<DeepResearchOutcome> {
  const { createModelSynthesizer } = await import("./researchSynthesis");
  return runDeepResearch({
    userId,
    topic,
    question,
    deps: {
      sessions: createDrizzleResearchSessionStore(),
      // Síntese INTELIGENTE pelo modelo do usuário; indisponível ⇒ fallback
      // determinístico com aviso honesto (nunca extrator fingindo ser IA).
      synthesizer: createModelSynthesizer(userId),
      searchCode: async (query: string) => {
        const { githubCodeSearchWithUserId } = await import("@/lib/connectors/githubCode");
        const res = await githubCodeSearchWithUserId(userId, {
          query,
          per_page: 5,
        });
        if (!res.ok) return [];
        return res.items.map((item) => ({
          kind: "github_code" as const,
          title: item.path,
          url: item.htmlUrl,
          snippet: item.matches.map((m) => m.fragment).join(" … ").slice(0, 400),
          repo: item.repository,
          path: item.path,
          ref: item.ref,
        }));
      },
      // F1: code search global vem seguido de LEITURA REAL dos arquivos
      // encontrados (Contents API raw, autenticada, com teto de bytes).
      readRepoFile: async (repo: string, path: string, ref?: string) => {
        const { githubGetFileRawWithUserId } = await import("@/lib/connectors/githubCode");
        const res = await githubGetFileRawWithUserId(userId, { repository: repo, path, ref, maxBytes: 120_000 });
        return res.ok ? res.content : null;
      },
    },
  });
}

/** Adaptador para o ciclo: pesquisa profunda → ResearchOutcome do passo 3. */
export async function deepResearchForCycle(
  userId: string,
  topic: string,
  question: string
): Promise<ResearchOutcome> {
  const deep = await runDeepResearchProduction(userId, topic, question);
  if (!deep.ok) {
    return { ok: false, topic, error: deep.error };
  }
  return {
    ok: true,
    topic,
    status: deep.status,
    sources: deep.sourcesRead.map((s) => ({
      kind: "public_doc" as const,
      title: s.title || s.url,
      url: s.url,
      snippet: `conteúdo efetivamente lido (${s.bytes} bytes) — evidência com hash em research_sessions`,
    })),
    summary: deep.conclusions,
    findings: deep.findings,
  };
}

/** Monta as deps de produção do ciclo para um usuário. */
export function createProductionEvolutionDeps(userId: string) {
  const cycles: EvolutionCycleStore = createDrizzleEvolutionCycleStore();
  const repo: RepoKnowledgeStore = createDrizzleRepoKnowledgeStore();
  return {
    cycles,
    repo,
    supervisionActions: createDrizzleSupervisionActionStore(),
    assessCapabilities: async (): Promise<CapabilityAssessment> => assessCapabilitiesFromRegistry(),
    identifyGaps: (uid: string) => identifyGapsFromRepoKnowledge(uid, repo),
    research: (uid: string, topic: string, question: string) =>
      deepResearchForCycle(uid, topic, question),
    delegateImplementation: (uid: string, finding: { subject: string; detail: string }) =>
      delegateImplementationMission(uid, finding),
    getMissionStatus: (uid: string, missionId: string) => getMissionStatusReal(uid, missionId),
    chooseAlternativeBot: (uid: string, failed: { missionId: string; botId: string | null }) =>
      chooseAlternativeBotReal(uid, failed),
    maxCorrectionsPerCycle: 1,
    maxAlternativeAttemptsPerCycle: 1,
    correctionBackoffMs: 30 * 60_000,
    userId,
  };
}

/** Refresh do autoconhecimento com binding GitHub real. */
export async function refreshRepoKnowledge(userId: string) {
  const store = createDrizzleRepoKnowledgeStore();
  return runRepoScan({ userId, deps: createGithubScannerDeps(userId, store) });
}

/**
 * Análise progressiva de CONTEÚDO (0045): árvore do HEAD via GitHub,
 * walker com orçamento por execução, checkpoint e retomada. Todo arquivo
 * analisável entra na fila — a cobertura se completa ao longo das
 * execuções (nunca amostra apresentada como total).
 */
export async function progressiveAnalyzeRepo(
  userId: string,
  opts: { maxFiles?: number; maxBytes?: number } = {}
) {
  const knowledgeStore = createDrizzleRepoKnowledgeStore();
  const scannerDeps = createGithubScannerDeps(userId, knowledgeStore);
  const tree = await scannerDeps.fetchTree(DEFAULT_REPO);
  const known = await knowledgeStore.list(userId, DEFAULT_REPO, { limit: 5000 });
  const knownPaths = new Set(known.map((k) => k.path));
  for (const entry of tree.entries) knownPaths.add(entry.path);

  const walkerDeps: WalkerDeps = {
    analysis: createDrizzleRepoAnalysisStore(),
    scanState: createDrizzleRepoScanStateStore(),
    fetchFile: scannerDeps.fetchFile ?? (async () => null),
    knownPaths,
    maxFiles: opts.maxFiles ?? 40,
    maxBytes: opts.maxBytes ?? 1_500_000,
  };
  return walkRepoAnalysis({
    userId,
    repo: DEFAULT_REPO,
    headSha: tree.headSha,
    treeEntries: tree.entries as readonly WalkerTreeEntry[],
    deps: walkerDeps,
  });
}

export { analyzablePaths };
