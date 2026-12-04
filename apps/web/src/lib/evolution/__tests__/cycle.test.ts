import { describe, expect, it } from "vitest";
import { createMemoryEvolutionCycleStore, findingHash } from "../cycleStore";
import { advanceEvolutionCycle, pickTopFinding, TOTAL_STEPS } from "../cycle";
import { createMemoryRepoKnowledgeStore } from "@/lib/selfknowledge/repoStore";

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

describe("ciclo de autoevolução — 12 passos", () => {
  function makeDeps(overrides: Parameters<typeof makeDepsImpl>[0] = {}) {
    return makeDepsImpl(overrides);
  }

  function makeDepsImpl(overrides: {
    delegate?: (userId: string, finding: { subject: string; detail: string }) => Promise<{ ok: true; missionId: string } | { ok: false; reason: string }>;
    identifyGaps?: () => Promise<{ kind: "gap" | "limitation" | "incomplete" | "opportunity" | "failure"; subject: string; detail: string; evidence: string[]; priority: "low" | "medium" | "high" }[]>;
    maxStepsPerRun?: number;
  }) {
    const delegations: { userId: string; finding: { subject: string; detail: string } }[] = [];
    const researches: string[] = [];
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
          return { ok: true as const, missionId: "mission-123" };
        }),
        maxStepsPerRun: overrides.maxStepsPerRun,
      },
      delegations,
      researches,
    };
  }

  it("executa os 12 passos e finaliza com relatório consolidado", async () => {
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
  });

  it("é RETOMÁVEL: maxStepsPerRun divide o ciclo entre invocações sem repetir", async () => {
    const { deps, delegations } = makeDeps({ maxStepsPerRun: 4 });
    const r1 = await advanceEvolutionCycle("u1", { deps });
    expect(r1.ok && r1.currentStep).toBe(5);
    expect(r1.ok && r1.status).toBe("running");

    const r2 = await advanceEvolutionCycle("u1", { deps });
    expect(r2.ok && r2.currentStep).toBe(9);

    const r3 = await advanceEvolutionCycle("u1", { deps });
    expect(r3.ok && r3.status).toBe("succeeded");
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
    await advanceEvolutionCycle("u1", { deps, });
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
