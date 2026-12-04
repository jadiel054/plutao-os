import { describe, expect, it } from "vitest";
import { decideSupervision, runSupervision, type DelegationObservation } from "../supervision";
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
});
