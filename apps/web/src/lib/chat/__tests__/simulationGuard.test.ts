import { describe, expect, it } from "vitest";
import {
  buildTurnTrace,
  decideSimulation,
  detectClaimedActions,
} from "@/lib/chat/simulationGuard";

describe("trava de evidência de execução (anti-simulação)", () => {
  it("bloqueia o caso do avatar: afirmação sem ferramenta executada", () => {
    const decision = decideSimulation({
      assistantText: "Entendido, avatar atualizado.",
      executedEvidence: [],
    });
    expect(decision.blocked).toBe(true);
    if (decision.blocked) {
      expect(decision.correction).toContain("não executei");
      expect(decision.correction).toContain("simulação");
    }
  });

  it("com evidência executada, afirmação passa", () => {
    const decision = decideSimulation({
      assistantText: "Criei a missão e ela está enfileirada.",
      executedEvidence: ["missao_criada_runtime"],
    });
    expect(decision.blocked).toBe(false);
  });

  it("negação, hipótese e pergunta não são afirmação", () => {
    expect(detectClaimedActions("Não atualizei seu avatar ainda.")).toEqual([]);
    expect(detectClaimedActions("Quer que eu troque seu avatar?")).toEqual([]);
    expect(detectClaimedActions("Se eu atualizar o avatar, ele muda no Live.")).toEqual([]);
  });

  it("trace do turno registra bloqueio e ferramentas", () => {
    const decision = decideSimulation({
      assistantText: "Enviei a mensagem para você.",
      executedEvidence: [],
    });
    const trace = buildTurnTrace({
      manifestVersion: "abcd1234",
      executedEvidence: [],
      decision,
    });
    expect(trace.simulationBlocked).toBe(true);
    expect(trace.toolsExecuted).toEqual([]);
    expect(trace.claimedActions.length).toBeGreaterThan(0);
  });
});
