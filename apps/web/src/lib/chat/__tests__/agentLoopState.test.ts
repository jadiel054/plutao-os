import { describe, expect, it } from "vitest";
import {
  announcesFutureStep,
  canTransitionLoop,
  classifyRecovery,
  detectHumanChallenge,
  evaluateBrowserObjective,
} from "../agentLoopState";

describe("máquina de estados do loop", () => {
  it("transições válidas e inválidas", () => {
    expect(canTransitionLoop("executando", "esperando_login")).toBe(true);
    expect(canTransitionLoop("esperando_login", "retomando")).toBe(true);
    expect(canTransitionLoop("esperando_humano", "retomando")).toBe(true);
    expect(canTransitionLoop("concluido_evidencia", "executando")).toBe(false);
    expect(canTransitionLoop("esperando_login", "concluido_evidencia")).toBe(false);
  });
});

describe("anúncio de próximo passo nunca conclui (falha da prova Kiwify)", () => {
  it("detecta a frase exata da falha", () => {
    expect(
      announcesFutureStep("Próximo passo: ler o conteúdo da tela para localizar o botão de login")
    ).toBe(true);
    expect(announcesFutureStep("Agora vou clicar em Login")).toBe(true);
    expect(announcesFutureStep("Li a tela e encontrei 3 produtos")).toBe(false);
  });

  it("objetivo aberto + anúncio → continuar executando", () => {
    const ev = evaluateBrowserObjective({
      objective: "abra a Kiwify, faça login e liste meus produtos",
      finalText: "Próximo passo: ler a tela para localizar o login",
      evidence: { pageUrl: "https://kiwify.com.br", pageTitle: "Kiwify", successfulSteps: 1 },
    });
    expect(ev.decision).toBe("continue");
    expect(ev.state).toBe("executando");
  });

  it("insistências esgotadas → bloqueio nomeado, nunca sucesso fingido", () => {
    const ev = evaluateBrowserObjective({
      objective: "abra a Kiwify e liste meus produtos",
      finalText: "Vou procurar os produtos",
      evidence: { pageUrl: "https://kiwify.com.br", successfulSteps: 1 },
      nudges: 3,
      maxNudges: 3,
    });
    expect(ev.decision).toBe("blocked");
    expect(ev.state).toBe("bloqueado_nomeado");
  });
});

describe("DoD com critério verificável", () => {
  it("pedido simples com página observada conclui", () => {
    const ev = evaluateBrowserObjective({
      objective: "abra https://example.com e me diga o título",
      finalText: "A página é “Example Domain” (https://example.com).",
      evidence: { pageUrl: "https://example.com", pageTitle: "Example Domain", successfulSteps: 1 },
    });
    expect(ev.decision).toBe("complete");
    expect(ev.state).toBe("concluido_evidencia");
  });

  it("multi-passo sem snapshot não conclui só por abrir a página", () => {
    const ev = evaluateBrowserObjective({
      objective: "entre na Kiwify e liste meus produtos",
      finalText: "Abri a Kiwify.",
      evidence: { pageUrl: "https://kiwify.com.br", pageTitle: "Kiwify", successfulSteps: 1 },
    });
    expect(ev.decision).toBe("continue");
  });

  it("multi-passo com snapshot e passos conclui com evidência", () => {
    const ev = evaluateBrowserObjective({
      objective: "entre na Kiwify e liste meus produtos",
      finalText: "Na tela de produtos encontrei: Curso A e Ebook B.",
      evidence: {
        pageUrl: "https://dashboard.kiwify.com.br/products",
        pageTitle: "Produtos",
        snapshotText: "[1] link \"Curso A\" [2] link \"Ebook B\"",
        successfulSteps: 4,
      },
    });
    expect(ev.decision).toBe("complete");
  });

  it("sem evidência nenhuma não conclui", () => {
    const ev = evaluateBrowserObjective({
      objective: "abra o site e resuma",
      finalText: "Resumo pronto.",
      evidence: {},
    });
    expect(ev.decision).toBe("continue");
  });
});

describe("recuperação de erro", () => {
  it("captcha/2FA → esperando humano", () => {
    expect(detectHumanChallenge({ text: "Confirme que você não é um robô — captcha" })).toContain("captcha");
    expect(classifyRecovery({ snapshotText: "Digite o código de verificação enviado" }).action).toBe(
      "waiting_human"
    );
  });

  it("timeout/elemento sumido → alternativa sozinho", () => {
    expect(classifyRecovery({ error: "ACTION_FAILED", message: "timeout waiting for selector" }).action).toBe(
      "retry_alternative"
    );
    expect(classifyRecovery({ error: "ELEMENT_NOT_FOUND" }).action).toBe("retry_alternative");
  });

  it("mesma falha repetida → bloqueio nomeado anti-loop", () => {
    const d = classifyRecovery({ error: "ACTION_FAILED", repeatCount: 3, maxRepeats: 3 });
    expect(d.action).toBe("blocked");
    expect(d.reason).toContain("loop");
  });

  it("controle humano → esperando humano", () => {
    expect(classifyRecovery({ error: "HUMAN_IN_CONTROL" }).action).toBe("waiting_human");
  });
});
