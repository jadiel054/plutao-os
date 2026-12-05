import { describe, expect, it } from "vitest";
import { decideSupervision, rankAlternativeBots, runSupervision, type DelegationObservation } from "../supervision";
import { classifyFailureCause, createMemorySupervisionActionStore } from "../supervisionStore";
import type { DelegateToBotInput, DelegateToBotResult } from "@/lib/bots/network";

function obs(overrides: Partial<DelegationObservation> = {}): DelegationObservation {
  return {
    missionId: "m-1",
    botId: "bot-1",
    objective: "implementar feature X",
    role: "dev",
    status: "RUNNING",
    currentState: "EXECUTING",
    hasErrors: false,
    errorCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("decideSupervision — política de coordenação", () => {
  it("entrega concluída → monitor", () => {
    const d = decideSupervision([obs({ status: "COMPLETED", currentState: "COMPLETED" })]);
    expect(d[0].action).toBe("monitor");
  });

  it("falha com erros e orçamento → redelegate", () => {
    const d = decideSupervision([obs({ status: "FAILED", hasErrors: true, errorCount: 2 })]);
    expect(d[0].action).toBe("redelegate");
  });

  it("orçamento de re-delegação é respeitado (excedentes escalam)", () => {
    const d = decideSupervision(
      [obs({ missionId: "m-1" }), obs({ missionId: "m-2" }), obs({ missionId: "m-3" })].map((o, i) => ({
        ...o,
        status: "FAILED" as const,
        hasErrors: true,
        errorCount: i + 1,
      })),
      { redelegationBudget: 1 }
    );
    expect(d[0].action).toBe("redelegate");
    expect(d[1].action).toBe("escalate");
    expect(d[2].action).toBe("escalate");
  });

  it("em andamento → monitor", () => {
    const d = decideSupervision([obs()]);
    expect(d[0].action).toBe("monitor");
  });
});

describe("runSupervision — fluxo real de re-delegação", () => {
  it("re-delega via delegateTaskToBot com idempotencyKey e contexto do erro", async () => {
    const calls: DelegateToBotInput[] = [];
    const delegate = async (input: DelegateToBotInput): Promise<DelegateToBotResult> => {
      calls.push(input);
      return {
        ok: true,
        missionId: "mission-new",
        executionId: "exec-new",
        jobId: "job-new",
        status: "CREATED",
        deduplicated: false,
        sender: { kind: "nix", botId: null },
      };
    };
    const result = await runSupervision({
      userId: "u1",
      listDelegations: async () => [obs({ status: "FAILED", hasErrors: true, errorCount: 1 })],
      delegate,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.redelegated).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].botId).toBe("bot-1");
    expect(calls[0].parentMissionId).toBe("m-1");
    expect(calls[0].idempotencyKey).toContain("supervision:");
    expect(result.report).toContain("Relatório de supervisão");
    expect(result.report).toContain("Re-delegações executadas");
  });

  it("sem delegações não há falha — relatório vazio e honesto", async () => {
    const result = await runSupervision({
      userId: "u1",
      listDelegations: async () => [],
      delegate: async () => {
        throw new Error("não deveria ser chamado");
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.observed).toBe(0);
    expect(result.redelegated).toHaveLength(0);
    expect(result.report).toContain("observadas: 0");
  });

  it("falha do store é reportada, nunca mascarada", async () => {
    const result = await runSupervision({
      userId: "u1",
      listDelegations: async () => {
        throw new Error("db indisponível");
      },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("db indisponível");
  });

  it("escolhe bot ALTERNATIVO quando a causa é agent_limitation e transmite o ERRO CONCRETO", async () => {
    const chosen: { failed: { missionId: string; botId: string | null; cause: string } }[] = [];
    const calls: DelegateToBotInput[] = [];
    const delegate = async (input: DelegateToBotInput): Promise<DelegateToBotResult> => {
      calls.push(input);
      return {
        ok: true,
        missionId: "mission-new",
        executionId: "exec-new",
        jobId: "job-new",
        status: "CREATED",
        deduplicated: false,
        sender: { kind: "nix", botId: null },
      };
    };
    const result = await runSupervision({
      userId: "u1",
      listDelegations: async () => [
        obs({ status: "FAILED", hasErrors: true, errorCount: 1, errors: ["TypeError: cannot read property 'map' of undefined"] }),
      ],
      delegate,
      chooseAlternativeBot: async (_userId, failed) => {
        chosen.push({ failed });
        return "bot-2";
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.redelegated).toHaveLength(1);
    expect(result.redelegated[0].botId).toBe("bot-2");
    expect(chosen[0].failed.cause).toBe("code_error");
    expect(calls[0].botId).toBe("bot-2");
    expect(calls[0].context).toContain("TypeError: cannot read property 'map' of undefined");
    expect(calls[0].context).toContain("ERROS REAIS observados");
    expect(calls[0].context).toContain("estratégia DEVE mudar");
  });

  it("sem bot alternativo disponível, re-delega ao MESMO bot (nunca abandona)", async () => {
    const calls: DelegateToBotInput[] = [];
    const delegate = async (input: DelegateToBotInput): Promise<DelegateToBotResult> => {
      calls.push(input);
      return {
        ok: true,
        missionId: "mission-new",
        executionId: "exec-new",
        jobId: "job-new",
        status: "CREATED",
        deduplicated: false,
        sender: { kind: "nix", botId: null },
      };
    };
    const result = await runSupervision({
      userId: "u1",
      listDelegations: async () => [
        obs({ status: "FAILED", hasErrors: true, errorCount: 1, errors: ["agent não conseguiu concluir o objective — input inválido"] }),
      ],
      delegate,
      chooseAlternativeBot: async () => null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.redelegated).toHaveLength(1);
    expect(calls[0].botId).toBe("bot-1");
  });

  it("audita cada ação em SupervisionActionStore e dedup por idempotencyKey (tentativas incrementam)", async () => {
    const store = createMemorySupervisionActionStore();
    const calls: DelegateToBotInput[] = [];
    const delegate = async (input: DelegateToBotInput): Promise<DelegateToBotResult> => {
      calls.push(input);
      return {
        ok: true,
        missionId: "mission-new",
        executionId: "exec-new",
        jobId: "job-new",
        status: "CREATED",
        deduplicated: false,
        sender: { kind: "nix", botId: null },
      };
    };
    const delegations = async () => [obs({ status: "FAILED", hasErrors: true, errorCount: 1, errors: ["tool 'github' fail-closed: capability recusada"] })];

    await runSupervision({ userId: "u1", listDelegations: delegations, delegate, supervisionActions: store });
    const firstCalls = calls.length;
    expect(firstCalls).toBe(1);
    expect(calls[0].idempotencyKey).toBe("supervision:m-1:0");

    const afterFirst = await store.listByMission("u1", "m-1");
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].decision).toBe("redelegate");
    expect(afterFirst[0].attempt).toBe(1);
    expect(afterFirst[0].cause).toBe("tool_failure");

    await runSupervision({ userId: "u1", listDelegations: delegations, delegate, supervisionActions: store, cooldownMs: 0 });
    expect(calls.length).toBe(2);
    expect(calls[1].idempotencyKey).toBe("supervision:m-1:1");

    const afterSecond = await store.listByMission("u1", "m-1");
    expect(afterSecond).toHaveLength(2);
    expect(afterSecond[1].attempt).toBe(2);
  });
});

describe("decideSupervision — limites, causas e backoff", () => {
  it("classificação de causa de falhas REAIS", () => {
    expect(classifyFailureCause("403 forbidden: usuário sem autorização")).toBe("permission_denied");
    expect(classifyFailureCause("ETIMEDOUT econnreset na rede")).toBe("environment");
    expect(classifyFailureCause("tool 'browser' fail-closed: capability recusada")).toBe("tool_failure");
    expect(classifyFailureCause("TypeError: cannot read properties of null")).toBe("code_error");
    expect(classifyFailureCause("provider respondeu 429 rate limit")).toBe("environment");
    expect(classifyFailureCause("objective inválido: input de entrada não valida")).toBe("agent_limitation");
    expect(classifyFailureCause("motivo qualquer sem padrão conhecido")).toBe("unknown");
  });

  it("limite de tentativas por missão → escalate (nunca repetir para sempre)", () => {
    const attempts = new Map([["m-1", 3]]);
    const d = decideSupervision([obs({ status: "FAILED", hasErrors: true, errorCount: 1 })], {
      maxAttemptsPerMission: 3,
      attemptsByMission: attempts,
    });
    expect(d[0].action).toBe("escalate");
    expect(d[0].reason).toContain("limite de 3 tentativa(s)");
  });

  it("causa permission_denied → escalate mesmo com orçamento", () => {
    const causes = new Map([["m-1", "permission_denied" as const]]);
    const d = decideSupervision([obs({ status: "FAILED", hasErrors: true, errorCount: 1 })], {
      causesByMission: causes,
    });
    expect(d[0].action).toBe("escalate");
    expect(d[0].cause).toBe("permission_denied");
  });

  it("backoff em andamento → defer (não re-delega imediatamente)", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    const lastRedelegateAtByMission = new Map([["m-1", now.getTime() - 5 * 60_000]]);
    const d = decideSupervision([obs({ status: "FAILED", hasErrors: true, errorCount: 1 })], {
      attemptsByMission: new Map([["m-1", 1]]),
      lastRedelegateAtByMission,
      cooldownMs: 30 * 60_000,
      now: () => now,
    });
    expect(d[0].action).toBe("defer");
    expect(d[0].reason).toContain("backoff ativo");
  });

  it("backoff exponencial: segunda tentativa exige o dobro do intervalo", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    const lastRedelegateAtByMission = new Map([["m-1", now.getTime() - 45 * 60_000]]);
    const d = decideSupervision([obs({ status: "FAILED", hasErrors: true, errorCount: 1 })], {
      attemptsByMission: new Map([["m-1", 2]]),
      lastRedelegateAtByMission,
      cooldownMs: 30 * 60_000,
      now: () => now,
    });
    expect(d[0].action).toBe("defer");
  });

  it("backoff decorrido → re-delega normalmente", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    const lastRedelegateAtByMission = new Map([["m-1", now.getTime() - 31 * 60_000]]);
    const d = decideSupervision([obs({ status: "FAILED", hasErrors: true, errorCount: 1 })], {
      attemptsByMission: new Map([["m-1", 1]]),
      lastRedelegateAtByMission,
      cooldownMs: 30 * 60_000,
      now: () => now,
    });
    expect(d[0].action).toBe("redelegate");
  });
});

describe("rankAlternativeBots — escolha por COMPETÊNCIA (histórico real)", () => {
  const directory = [
    { id: "bot-a", name: "Alfa", status: "active", isArchived: false },
    { id: "bot-b", name: "Beta", status: "active", isArchived: false },
    { id: "bot-c", name: "Gama", status: "active", isArchived: false },
    { id: "bot-x", name: "Arquivado", status: "active", isArchived: true },
    { id: "bot-y", name: "Pausado", status: "paused", isArchived: false },
  ];

  it("maior taxa de sucesso com mínimo de tentativas vence (competência, não ordem)", () => {
    const stats = new Map([
      ["bot-a", { total: 10, succeeded: 9 }],
      ["bot-b", { total: 4, succeeded: 4 }],
      ["bot-c", { total: 6, succeeded: 1 }],
    ]);
    const pick = rankAlternativeBots(directory, stats, "bot-z");
    expect(pick?.botId).toBe("bot-b");
    expect(pick?.basis).toBe("competence");
  });

  it("bot que falhou, arquivado e pausado NUNCA são escolhidos", () => {
    const stats = new Map([
      ["bot-a", { total: 5, succeeded: 5 }],
      ["bot-x", { total: 10, succeeded: 10 }],
      ["bot-y", { total: 10, succeeded: 10 }],
    ]);
    const pick = rankAlternativeBots(directory, stats, "bot-a");
    expect(pick?.botId).toBe("bot-b");
    const pickB = rankAlternativeBots(directory, stats, "bot-b");
    expect(pickB?.botId).toBe("bot-a");
  });

  it("empate de taxa é desfeito por nome (determinístico)", () => {
    const stats = new Map([
      ["bot-c", { total: 4, succeeded: 2 }],
      ["bot-a", { total: 4, succeeded: 2 }],
    ]);
    const pick = rankAlternativeBots([directory[2], directory[0]], stats, null);
    expect(pick?.botId).toBe("bot-a");
  });

  it("SEM histórico para nenhum candidato: fallback seguro com limitação explícita (nunca pontuação inventada)", () => {
    const pick = rankAlternativeBots(directory, new Map(), "bot-z");
    expect(pick?.basis).toBe("fallback");
    expect(pick?.limitation).toContain("sem dados suficientes de competência");
    expect(["bot-a", "bot-b", "bot-c"]).toContain(pick?.botId);
  });

  it("nenhum candidato elegível → null (sem alternativa)", () => {
    const pick = rankAlternativeBots(
      [{ id: "bot-a", name: "Alfa", status: "active", isArchived: false }],
      new Map(),
      "bot-a"
    );
    expect(pick).toBeNull();
  });

  it("amostra pequena registra limitação honesta mesmo com competência", () => {
    const pick = rankAlternativeBots(directory, new Map([["bot-a", { total: 1, succeeded: 1 }]]), null);
    expect(pick?.basis).toBe("competence");
    expect(pick?.limitation).toContain("amostra pequena");
  });
});

describe("rankAlternativeBots — F3: score composto (especialidade/ferramentas/histórico comparável)", () => {
  const directory = [
    { id: "bot-code", name: "Coder", status: "active", isArchived: false, specialty: "code", tools: ["github.files.write", "shell"] },
    { id: "bot-doc", name: "Writer", status: "active", isArchived: false, specialty: "docs", tools: ["files.write"] },
    { id: "bot-off", name: "Offline", status: "active", isArchived: false, available: false, specialty: "code" },
  ];

  it("especialidade compatível com a categoria da missão vence (histórico igual)", () => {
    const stats = new Map([
      ["bot-code", { total: 4, succeeded: 2 }],
      ["bot-doc", { total: 4, succeeded: 2 }],
    ]);
    const pick = rankAlternativeBots(directory, stats, null, { category: "code" });
    expect(pick?.botId).toBe("bot-code");
    expect(pick?.basis).toBe("competence");
  });

  it("taxa de sucesso em tarefas COMPARÁVEIS pesa mais que a taxa global", () => {
    const stats = new Map([
      ["bot-code", { total: 10, succeeded: 9, comparableTotal: 4, comparableSucceeded: 0 }],
      ["bot-doc", { total: 10, succeeded: 5, comparableTotal: 4, comparableSucceeded: 4 }],
    ]);
    const pick = rankAlternativeBots(directory, stats, null, { category: "docs" });
    expect(pick?.botId).toBe("bot-doc");
  });

  it("ferramentas exigidas pela missão aumentam o score do candidato que as possui", () => {
    const stats = new Map([
      ["bot-code", { total: 2, succeeded: 1 }],
      ["bot-doc", { total: 2, succeeded: 1 }],
    ]);
    const pick = rankAlternativeBots(directory, stats, null, { requiredTools: ["github.files.write"] });
    expect(pick?.botId).toBe("bot-code");
  });

  it("bot indisponível (available: false) é desqualificado", () => {
    const pick = rankAlternativeBots(
      [directory[2]],
      new Map([["bot-off", { total: 5, succeeded: 5 }]]),
      null,
      { category: "code" }
    );
    expect(pick).toBeNull();
  });

  it("dados parciais: só especialidade declarada, sem histórico → competência pela especialidade (dados reais, sem invenção)", () => {
    const partial = [
      { id: "bot-code", name: "Coder", status: "active", isArchived: false, specialty: "code" },
      { id: "bot-doc", name: "Writer", status: "active", isArchived: false, specialty: "docs" },
    ];
    const pick = rankAlternativeBots(partial, new Map(), null, { category: "docs" });
    expect(pick?.botId).toBe("bot-doc");
    expect(pick?.basis).toBe("competence");
  });

  it("histórico de sucesso baixo registra limitação honesta", () => {
    const pick = rankAlternativeBots(directory, new Map([["bot-code", { total: 10, succeeded: 2 }]]), null);
    expect(pick?.basis).toBe("competence");
    expect(pick?.limitation).toContain("histórico de sucesso baixo");
  });
});
