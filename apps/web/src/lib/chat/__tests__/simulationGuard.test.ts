import { describe, expect, it } from "vitest";
import {
  buildTurnTrace,
  decideSimulation,
  detectClaimedActions,
  simulationBlockedStep,
} from "@/lib/chat/simulationGuard";

describe("trava de evidência de execução (anti-simulação)", () => {
  it("bloqueia o caso do avatar: afirmação sem ferramenta executada", () => {
    const decision = decideSimulation({
      assistantText: "Entendido, avatar atualizado.",
      executedEvidence: [],
    });
    expect(decision.blocked).toBe(true);
    if (decision.blocked) {
      expect(decision.correction).toContain("não vou fingir");
      expect(decision.correction).not.toContain("nomeando exatamente");
      expect(decision.correction).not.toMatch(/simulation_guard|manifesto/i);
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

describe("passo visível do bloqueio", () => {
  it("narra sem nome interno de código", () => {
    const step = simulationBlockedStep(["atualização de perfil/avatar"]);
    expect(step).not.toMatch(/simulation_guard|trava anti-simulação/i);
    expect(step).toContain("corrigi antes de responder");
  });
});
