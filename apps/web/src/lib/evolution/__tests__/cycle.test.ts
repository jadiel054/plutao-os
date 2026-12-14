import { describe, expect, it } from "vitest";
import { createMemoryEvolutionCycleStore, findingHash } from "../cycleStore";
import {
  advanceEvolutionCycle,
  evaluateEvidence,
  pickTopFinding,
  TOTAL_STEPS,
  type EvidenceItem,
  type MissionStatusInfo,
} from "../cycle";
import { createMemoryRepoKnowledgeStore } from "@/lib/selfknowledge/repoStore";

function evidenceOk(tipo = "tests", objetivo = "browser backend"): EvidenceItem[] {
  return [{ tipo, resultado: "passed", runId: "run-1", commit: "abc1234", objetivo, falhasPendentes: 0 }];
}

describe("cycleStore — dedup de findings por hash", () => {
  it("findingHash é determinístico e sensível a conteúdo", () => {
    const h1 = findingHash("gap", "Browser", "backend ausente");
    const h2 = findingHash("gap", "browser", "Backend Ausente");
    const h3 = findingHash("gap", "browser", "outro detalhe");
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it("appendFindings com dedup: mesmo finding não é registrado duas vezes", async () => {
    const store = createMemoryEvolutionCycleStore();
    const cycle = await store.create("u1", { trigger: "cron" });
    const first = await store.appendFindings("u1", cycle.id, [
      { kind: "gap", subject: "browser", detail: "backend ausente", evidence: [], priority: "high" },
    ]);
    expect(first).toEqual({ added: 1, duplicates: 0 });
    const second = await store.appendFindings("u1", cycle.id, [
      { kind: "gap", subject: "browser", detail: "backend ausente", evidence: ["outra-fonte"], priority: "high" },
    ]);
    expect(second.added).toBe(0);
    expect(second.duplicates).toBe(1);
    const rec = await store.get("u1", cycle.id);
    expect(rec?.findings).toHaveLength(1);
  });
});

type MissionOverride = Partial<MissionStatusInfo> & { missing?: boolean };

describe("ciclo de autoevolução — 16 passos com tracking real de missão", () => {
  function makeDeps(overrides: {
    delegate?: (userId: string, finding: { subject: string; detail: string }) => Promise<{ ok: true; missionId: string } | { ok: false; reason: string }>;
    identifyGaps?: () => Promise<{ kind: "gap" | "limitation" | "incomplete" | "opportunity" | "failure"; subject: string; detail: string; evidence: string[]; priority: "low" | "medium" | "high" }[]>;
    maxStepsPerRun?: number;
    mission?: MissionOverride;
    /** Estado REAL por missão (a correção cria nova missão com novo estado). */
    missionFor?: (missionId: string) => MissionStatusInfo | null;
    chooseAlternativeBot?: (userId: string, failed: { missionId: string; botId: string | null; errors: readonly string[] }) => Promise<{ botId: string } | null>;
    maxCorrectionsPerCycle?: number;
    correctionBackoffMs?: number;
    now?: () => Date;
  } = {}) {
    const delegations: { userId: string; finding: { subject: string; detail: string } }[] = [];
    const researches: string[] = [];
    const mission: MissionStatusInfo = {
      status: "COMPLETED",
      currentState: "COMPLETED",
      evidenceCount: 3,
      evidence: [...evidenceOk("tests"), ...evidenceOk("ci"), ...evidenceOk("build")],
      errorCount: 0,
      errors: [],
      botId: null,
      updatedAt: "2026-01-01T00:00:00Z",
      ...(overrides.mission ?? {}),
    };
    return {
      deps: {
        cycles: createMemoryEvolutionCycleStore(),
        repo: createMemoryRepoKnowledgeStore(),
        assessCapabilities: async () => ({
          capabilityIds: ["github.files.write", "bots.delegate"],
          missingOrStub: ["browser: backend não configurado"],
        }),
        identifyGaps: overrides.identifyGaps ?? (async () => [
          {
            kind: "gap" as const,
            subject: "browser backend",
            detail: "navegação web sem backend configurado",
            evidence: ["browser.ts"],
            priority: "high" as const,
          },
        ]),
        research: async (_uid: string, topic: string) => {
          researches.push(topic);
          return {
            ok: true as const,
            topic,
            sources: [{ kind: "github_code" as const, title: "src/browser.ts", url: null, snippet: "playwright" }],
            summary: "resumo",
            findings: [
              {
                kind: "opportunity" as const,
                subject: `pesquisa: ${topic}`,
                detail: "usar playwright como backend",
                evidence: ["playwright.dev"],
                priority: "medium" as const,
              },
            ],
          };
        },
        delegateImplementation: overrides.delegate ?? (async (userId: string, finding: { subject: string; detail: string }) => {
          delegations.push({ userId, finding });
          return { ok: true as const, missionId: `mission-${delegations.length}` };
        }),
        getMissionStatus: overrides.mission?.missing
          ? async () => null
          : async (_uid: string, missionId: string) =>
              overrides.missionFor ? overrides.missionFor(missionId) : { ...mission },
        chooseAlternativeBot: overrides.chooseAlternativeBot,
        maxStepsPerRun: overrides.maxStepsPerRun,
        maxCorrectionsPerCycle: overrides.maxCorrectionsPerCycle,
        correctionBackoffMs: overrides.correctionBackoffMs,
        now: overrides.now,
      },
      delegations,
      researches,
      mission,
    };
  }

  it("executa os 16 passos e finaliza com relatório consolidado (missão validada com evidência)", async () => {
    const { deps, delegations } = makeDeps();
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).toBe("succeeded");
    expect(outcome.currentStep).toBe(TOTAL_STEPS);
    expect(outcome.report).toContain("Ciclo de autoevolução");
    expect(outcome.report).toContain("## Findings");
    expect(delegations).toHaveLength(1);
    expect(delegations[0].finding.subject).toContain("browser backend");
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.results.some((r) => r.detail.startsWith("validação confirmada"))).toBe(true);
  });

  it("é RETOMÁVEL: maxStepsPerRun divide o ciclo entre invocações sem repetir", async () => {
    const { deps, delegations } = makeDeps({ maxStepsPerRun: 5 });
    const r1 = await advanceEvolutionCycle("u1", { deps });
    expect(r1.ok && r1.currentStep).toBe(6);
    expect(r1.ok && r1.status).toBe("running");

    const r2 = await advanceEvolutionCycle("u1", { deps });
    expect(r2.ok && r2.currentStep).toBe(11);

    const r3 = await advanceEvolutionCycle("u1", { deps });
    expect(r3.ok && r3.currentStep).toBe(TOTAL_STEPS);

    const r4 = await advanceEvolutionCycle("u1", { deps });
    expect(r4.ok && r4.status).toBe("succeeded");
    // delegação ocorre EXATAMENTE uma vez, mesmo com múltiplas invocações
    expect(delegations).toHaveLength(1);
  });

  it("no máximo UMA delegação por ciclo (proteção contra loops)", async () => {
    let calls = 0;
    const { deps } = makeDeps({
      delegate: async () => {
        calls++;
        return { ok: true as const, missionId: "m-1" };
      },
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok && outcome.status).toBe("succeeded");
    expect(calls).toBe(1);
  });

  it("evidência SEM ESTRUTURA não valida: registros textuais encerram deferred (nunca succeeded)", async () => {
    const { deps } = makeDeps({
      mission: {
        evidenceCount: 2,
        evidence: ["chave de cache ajustada", "CI passing: build verde"] as unknown as EvidenceItem[],
      },
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).toBe("deferred");
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.results.some((r) => r.detail.includes("evidência ESTRUTURADA"))).toBe(true);
    expect(rec?.results.some((r) => r.status === "executed" && r.detail.startsWith("validação confirmada"))).toBe(false);
    expect(rec?.decisions.some((d) => d.action === "defer")).toBe(true);
  });

  it("evidência 'tests failed' e 'ci failed' NUNCA validam (qualquer failed bloqueia o succeeded)", async () => {
    const { deps } = makeDeps({
      mission: {
        evidenceCount: 3,
        evidence: [...evidenceOk("tests"), { tipo: "tests", resultado: "failed", runId: "run-2", falhasPendentes: 2 }, ...evidenceOk("ci")],
      },
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).not.toBe("succeeded");
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.results.some((r) => r.detail.includes("evidência de FALHA"))).toBe(true);
    expect(rec?.results.some((r) => r.status === "executed" && r.detail.startsWith("validação confirmada"))).toBe(false);
  });

  it("falhasPendentes > 0 BLOQUEIA o succeeded mesmo com resultado passed", async () => {
    const evaluation = evaluateEvidence([
      { tipo: "tests", resultado: "passed", falhasPendentes: 1 },
    ]);
    expect(evaluation.verdict).toBe("failed");
  });

  it("array MISTO (item estruturado passed + texto 'tests failed') ⇒ unverified — nada é filtrado antes da validação", () => {
    const evaluation = evaluateEvidence([
      { tipo: "ci", resultado: "passed", runId: "run-1", commit: "abc", objetivo: "x" },
      "tests failed",
    ]);
    expect(evaluation.verdict).toBe("unverified");
    expect(evaluation.reason).toContain("sem estrutura válida");
  });

  it("só passed sem NENHUM item tests/ci/build ⇒ unverified (note/review não comprovam)", () => {
    const evaluation = evaluateEvidence([
      { tipo: "note", resultado: "passed" },
    ]);
    expect(evaluation.verdict).toBe("unverified");
    expect(evaluation.reason).toContain("tests/ci/build");
  });

  it("formato LEGADO na mesma coluna é FILTRADO antes da validação (issue #223) e não bloqueia", () => {
    const evaluation = evaluateEvidence([
      { id: "e1", type: "tool_result", content: "tool:github → PR aberto", source: "tool_dispatcher", createdAt: "2026-01-01T00:00:00Z" },
      { tipo: "ci", resultado: "passed", runId: "run-1", commit: "abc1234", objetivo: "x" },
    ]);
    expect(evaluation.verdict).toBe("validated");
    expect(evaluation.reason).toContain("legada");
  });

  it("APENAS formato legado ⇒ unverified explícito (legado não comprova nada)", () => {
    const evaluation = evaluateEvidence([
      { id: "e1", type: "tool_result", content: "tool:github → ok", source: "tool_dispatcher", createdAt: "2026-01-01T00:00:00Z" },
      { id: "e2", type: "tool_result", content: "tool:github → ok 2", source: "tool_dispatcher", createdAt: "2026-01-01T00:01:00Z" },
    ]);
    expect(evaluation.verdict).toBe("unverified");
    expect(evaluation.reason).toContain("formato legado");
  });

  it("falha no formato LEGADO NÃO é escondida: tool_error/status error ⇒ failed", () => {
    const evaluation = evaluateEvidence([
      { tipo: "ci", resultado: "passed", runId: "run-1", commit: "abc", objetivo: "x" },
      { id: "e1", type: "tool_error", content: "tool:github error: falhou", source: "tool_dispatcher", createdAt: "2026-01-01T00:00:00Z" },
    ]);
    expect(evaluation.verdict).toBe("failed");
    const evaluation2 = evaluateEvidence([
      { id: "e1", type: "tool_result", status: "error", content: "falhou", source: "tool_dispatcher", createdAt: "2026-01-01T00:00:00Z" },
      { tipo: "tests", resultado: "passed", runId: "run-1", commit: "abc", objetivo: "x" },
    ]);
    expect(evaluation2.verdict).toBe("failed");
  });

  it("CI success com evidência estruturada completa valida a missão", async () => {
    const { deps } = makeDeps({
      mission: {
        evidenceCount: 1,
        evidence: evidenceOk("ci"),
      },
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).toBe("succeeded");
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.results.some((r) => r.status === "executed" && r.detail.startsWith("validação confirmada"))).toBe(true);
  });

  it("CRIAR MISSÃO NÃO É CONCLUIR: missão COMPLETED sem evidência encerra ciclo como deferred", async () => {
    const { deps } = makeDeps({
      mission: { evidenceCount: 0, evidence: [], status: "COMPLETED", currentState: "COMPLETED" },
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).toBe("deferred");
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.decisions.some((d) => d.action === "defer")).toBe(true);
    expect(rec?.results.some((r) => r.detail.includes("NÃO validado"))).toBe(true);
  });

  it("missão em execução SEGURA o ciclo no passo 8 (ciclo não conclui cedo)", async () => {
    const { deps } = makeDeps({
      mission: { status: "EXECUTING", currentState: "EXECUTING" },
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).toBe("running");
    expect(outcome.currentStep).toBe(8);
    const rec = await deps.cycles.latestRunning("u1");
    expect(rec?.results.some((r) => r.detail.includes("monitoramento"))).toBe(true);
    expect(rec?.results.some((r) => r.detail.includes("criação de missão não é conclusão"))).toBe(true);
  });

  it("falha da missão → correção re-delega COM O ERRO CONCRETO no contexto", async () => {
    const { deps, delegations } = makeDeps({
      missionFor: (missionId) =>
        missionId === "mission-1"
          ? {
              status: "FAILED",
              currentState: "FAILED",
              evidenceCount: 0,
              errorCount: 1,
              errors: ["TypeError: cannot read property 'id' of undefined em repoScanner.ts:120"],
              botId: null,
              updatedAt: "2026-01-01T00:00:00Z",
            }
          : {
              status: "COMPLETED",
              currentState: "COMPLETED",
              evidenceCount: 3,
              evidence: [...evidenceOk("tests"), ...evidenceOk("ci"), ...evidenceOk("build")],
              errorCount: 0,
              errors: [],
              botId: null,
              updatedAt: "2026-01-02T00:00:00Z",
            },
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // após a correção, a nova missão (mission-2) é válida → succeeded
    expect(outcome.status).toBe("succeeded");
    expect(delegations).toHaveLength(2);
    const correction = delegations[1];
    expect(correction.finding.detail).toContain("ERROS REAIS");
    expect(correction.finding.detail).toContain("TypeError");
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.results.some((r) => r.missionId === "mission-2" && r.detail.startsWith("correção (tentativa 1)"))).toBe(true);
  });

  it("limite de correções é respeitado: sem agente alternativo → ciclo escalado (sem loop infinito)", async () => {
    const { deps, delegations } = makeDeps({
      missionFor: () => ({
        status: "FAILED",
        currentState: "FAILED",
        evidenceCount: 0,
        errorCount: 1,
        errors: ["TypeError: crash no executor"],
        botId: null,
        updatedAt: "2026-01-01T00:00:00Z",
      }),
      chooseAlternativeBot: async () => null,
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).toBe("escalated");
    expect(delegations).toHaveLength(2); // original + 1 correção, nada além
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.decisions.some((d) => d.action === "escalate")).toBe(true);
  });

  it("agente ALTERNATIVO é usado quando o executor falha e há bot disponível", async () => {
    const { deps, delegations } = makeDeps({
      missionFor: (missionId) =>
        missionId === "mission-3"
          ? {
              status: "COMPLETED",
              currentState: "COMPLETED",
              evidenceCount: 2,
              evidence: [...evidenceOk("tests"), ...evidenceOk("ci")],
              errorCount: 0,
              errors: [],
              botId: "bot-alternativo",
              updatedAt: "2026-01-03T00:00:00Z",
            }
          : {
              status: "FAILED",
              currentState: "FAILED",
              evidenceCount: 0,
              errorCount: 1,
              errors: ["limite do agente: tarefa fora da especialização"],
              botId: null,
              updatedAt: "2026-01-01T00:00:00Z",
            },
      chooseAlternativeBot: async () => ({ botId: "bot-alternativo" }),
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // correção (mission-2) ainda falha → passo 11 delega mission-3 via alternativa → validada
    expect(outcome.status).toBe("succeeded");
    expect(delegations).toHaveLength(3);
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.results.some((r) => r.detail.startsWith("agente alternativo (bot-alternativo)"))).toBe(true);
  });

  it("backoff de correção: falha recente adia a re-delegação para a próxima invocação", async () => {
    let nowMs = 1_000_000;
    const { deps, delegations } = makeDeps({
      missionFor: (missionId) =>
        missionId === "mission-1"
          ? {
              status: "FAILED",
              currentState: "FAILED",
              evidenceCount: 0,
              errorCount: 1,
              errors: ["TypeError: crash"],
              botId: null,
              updatedAt: new Date(999_000).toISOString(),
            }
          : {
              status: "COMPLETED",
              currentState: "COMPLETED",
              evidenceCount: 1,
              evidence: evidenceOk("tests"),
              errorCount: 0,
              errors: [],
              botId: null,
              updatedAt: new Date(1_100_000).toISOString(),
            },
      correctionBackoffMs: 60_000,
      now: () => new Date(nowMs),
    });
    const r1 = await advanceEvolutionCycle("u1", { deps });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.status).toBe("running");
    expect(delegations).toHaveLength(1);
    const rec = await deps.cycles.latestRunning("u1");
    expect(rec?.results.some((r) => r.detail.includes("backoff de correção"))).toBe(true);

    nowMs += 120_000;
    const r2 = await advanceEvolutionCycle("u1", { deps });
    expect(r2.ok && r2.status).toBe("succeeded");
    expect(delegations).toHaveLength(2);
  });

  it("missão não encontrada → ciclo termina blocked (nunca succeeded sem validar)", async () => {
    const { deps } = makeDeps({ mission: { missing: true } });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).toBe("deferred");
    const rec = await deps.cycles.latestCompleted("u1");
    expect(rec?.results.some((r) => r.detail.includes("não encontrada no runtime"))).toBe(true);
  });

  it("delegação recusada registra decisão de defer e o ciclo NÃO falha", async () => {
    const { deps } = makeDeps({
      delegate: async () => ({ ok: false as const, reason: "fila indisponível" }),
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok && outcome.status).toBe("succeeded");
    const store = deps.cycles;
    const rec = await store.latestCompleted("u1");
    expect(rec?.results.some((r) => r.status === "failed" && r.detail.includes("fila indisponível"))).toBe(true);
    expect(rec?.decisions.some((d) => d.action === "defer")).toBe(true);
  });

  it("store indisponível recusa o ciclo (fail-closed, nada inventado)", async () => {
    const { deps } = makeDeps();
    (deps.cycles as { available: () => Promise<boolean> }).available = async () => false;
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("STORE_UNAVAILABLE");
  });

  it("sem finding high no passo 7, nenhuma delegação acontece", async () => {
    const { deps, delegations } = makeDeps({
      identifyGaps: async () => [
        { kind: "limitation", subject: "doc antiga", detail: "atualizar referência", evidence: [], priority: "low" },
      ],
    });
    const outcome = await advanceEvolutionCycle("u1", { deps });
    expect(outcome.ok && outcome.status).toBe("succeeded");
    expect(delegations).toHaveLength(0);
  });

  it("pesquisa é executada para o finding mais urgente (passo 3)", async () => {
    const { deps, researches } = makeDeps();
    await advanceEvolutionCycle("u1", { deps });
    expect(researches.length).toBeGreaterThanOrEqual(1);
    expect(researches[0]).toContain("browser backend");
  });

  it("pickTopFinding ordena por prioridade com ordem estável", () => {
    const findings = [
      { id: "1", hash: "h1", kind: "gap" as const, subject: "a", detail: "", evidence: [], priority: "low" as const, createdAt: "2026-01-01T00:00:00Z" },
      { id: "2", hash: "h2", kind: "gap" as const, subject: "b", detail: "", evidence: [], priority: "high" as const, createdAt: "2026-01-02T00:00:00Z" },
      { id: "3", hash: "h3", kind: "gap" as const, subject: "c", detail: "", evidence: [], priority: "medium" as const, createdAt: "2026-01-03T00:00:00Z" },
    ];
    expect(pickTopFinding(findings)?.id).toBe("2");
    expect(pickTopFinding(findings, "medium")?.id).toBe("2");
    expect(pickTopFinding(findings, "high")?.id).toBe("2");
    const onlyLow = findings.filter((f) => f.priority === "low");
    expect(pickTopFinding(onlyLow, "high")).toBeNull();
  });
});
