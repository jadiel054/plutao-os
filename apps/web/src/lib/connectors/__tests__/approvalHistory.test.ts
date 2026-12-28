import { describe, expect, it } from "vitest";
import {
  buildApprovalHistory,
  runGateOutcome,
  runGateTitle,
  writeGateOutcome,
  type DecidedRunGate,
  type DecidedWriteGate,
} from "../approvalHistory";

const write = (over: Partial<DecidedWriteGate>): DecidedWriteGate => ({
  id: "w1",
  provider: "github",
  summary: "Criar repositório plutao-teste",
  status: "executed",
  decision: "approved",
  error: null,
  decidedAt: "2026-12-27T10:00:00.000Z",
  executedAt: "2026-12-27T10:01:00.000Z",
  updatedAt: "2026-12-27T10:01:00.000Z",
  ...over,
});

const run = (over: Partial<DecidedRunGate>): DecidedRunGate => ({
  id: "r1",
  kind: "login_password",
  platform: "kiwify.com.br",
  status: "resolved",
  objective: "Ver produtos na Kiwify",
  resolvedAt: "2026-12-27T11:00:00.000Z",
  updatedAt: "2026-12-27T11:00:00.000Z",
  ...over,
});

describe("histórico de aprovações", () => {
  it("desfechos humanos dos dois tipos, sem termo interno", () => {
    expect(writeGateOutcome("executed", "approved")).toBe("Aprovado e executado");
    expect(writeGateOutcome("approved", "approved")).toContain("Aprovado");
    expect(writeGateOutcome("rejected", "rejected")).toBe("Rejeitado por você");
    expect(writeGateOutcome("failed", "approved")).toBe("Não executado");
    expect(runGateOutcome("resolved")).toBe("Confirmado por você");
    expect(runGateOutcome("cancelled")).toBe("Cancelado");
    expect(runGateOutcome("expired")).toBe("Expirou sem confirmação");
    expect(runGateTitle("login_code", "kiwify.com.br")).toBe("Login em kiwify.com.br");
    expect(runGateTitle("approval", null)).toBe("Aprovação");
  });

  it("fila única mais recente primeiro; pendente nunca entra", () => {
    const items = buildApprovalHistory(
      [
        write({}),
        write({ id: "w-pendente", status: "pending", decision: null, executedAt: null }),
        write({
          id: "w-rejeitado",
          status: "rejected",
          decision: "rejected",
          executedAt: null,
          decidedAt: "2026-12-27T12:00:00.000Z",
          updatedAt: "2026-12-27T12:00:00.000Z",
        }),
      ],
      [run({}), run({ id: "r-pendente", status: "pending", resolvedAt: null })]
    );
    expect(items.map((i) => i.id)).toEqual(["w-rejeitado", "r1", "w1"]);
    expect(items[0].outcome).toBe("Rejeitado por você");
    expect(items[1].title).toBe("Login em kiwify.com.br");
    expect(items[2].decidedAt).toBe("2026-12-27T10:01:00.000Z");
  });

  it("falha mostra erro sanitizado; sucesso não carrega erro nem payload", () => {
    const items = buildApprovalHistory(
      [
        write({ id: "w-falha", status: "failed", error: "Gate expirado antes da finalização." }),
        write({ id: "w-ok", error: "resíduo antigo" }),
      ],
      []
    );
    expect(items.find((i) => i.id === "w-falha")?.error).toContain("expirado");
    expect(items.find((i) => i.id === "w-ok")?.error).toBeNull();
    expect(JSON.stringify(items)).not.toContain("payload");
  });

  it("sem data de desfecho cai para updatedAt e respeita o limite", () => {
    const items = buildApprovalHistory(
      [
        write({ id: "a", decidedAt: null, executedAt: null, updatedAt: "2026-12-27T09:00:00.000Z" }),
        write({ id: "b", decidedAt: null, executedAt: null, updatedAt: "2026-12-27T13:00:00.000Z" }),
      ],
      [],
      1
    );
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe("b");
    expect(items[0].decidedAt).toBe("2026-12-27T13:00:00.000Z");
    expect(buildApprovalHistory([], [])).toEqual([]);
  });
});
