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

describe("DoD restos 349 — login não conclui com JSON/sem gate", () => {
  const mlHome = {
    pageUrl: "https://www.mercadolivre.com.br/",
    pageTitle: "Mercado Livre",
    snapshotText: '[1] link "Entre" (href=https://www.mercadolivre.com.br/login) [2] link "Crie a sua conta"',
    successfulSteps: 2,
  };

  it("JSON cru ecoado não conclui, mesmo com evidência de página", () => {
    const ev = evaluateBrowserObjective({
      objective: "entre no Mercado Livre e veja meus afiliados",
      finalText:
        '{"title":"Mercado Livre","text":"Entre","elements":[{"label":"Entre","href":"https://www.mercadolivre.com.br/login"}]}',
      evidence: mlHome,
    });
    expect(ev.decision).toBe("continue");
    expect(ev.state).toBe("executando");
  });

  it("tela com entrada de login e sem gate aberto não conclui", () => {
    const ev = evaluateBrowserObjective({
      objective: "entre no Mercado Livre e veja meus afiliados",
      finalText: "Abri o Mercado Livre e já está tudo pronto.",
      evidence: mlHome,
    });
    expect(ev.decision).toBe("continue");
    expect(ev.reason).toContain("nenhum card de login foi aberto");
  });

  it("com gate aberto, espera nomeada — não conclusão nem empurrão", () => {
    const ev = evaluateBrowserObjective({
      objective: "entre no Mercado Livre e veja meus afiliados",
      finalText: "Parei para você entrar.",
      evidence: { ...mlHome, gateOpened: true },
    });
    expect(ev.decision).toBe("waiting_login");
    expect(ev.state).toBe("esperando_login");
  });

  it("passado preservado: Kiwify logada lista produtos e conclui", () => {
    const ev = evaluateBrowserObjective({
      objective: "entre na Kiwify e liste meus produtos",
      finalText: "Na tela de produtos encontrei: Curso A e Ebook B.",
      evidence: {
        pageUrl: "https://dashboard.kiwify.com.br/products",
        pageTitle: "Produtos",
        snapshotText: '[1] link "Curso A" [2] link "Ebook B"',
        successfulSteps: 4,
        gateOpened: true,
      },
    });
    expect(ev.decision).toBe("complete");
  });

  it("passado preservado: Wikipedia título conclui; JSON pedido conclui", () => {
    expect(
      evaluateBrowserObjective({
        objective: "abra a Wikipedia e me diga o título",
        finalText: "O título exato da página é “Wikipédia, a enciclopédia livre”.",
        evidence: {
          pageUrl: "https://pt.wikipedia.org/",
          pageTitle: "Wikipédia, a enciclopédia livre",
          snapshotText: '[1] link "Artigo em destaque"',
          successfulSteps: 1,
        },
      }).decision
    ).toBe("complete");
    expect(
      evaluateBrowserObjective({
        objective: "abra a página e devolva em json o título",
        finalText: '{"title":"Wikipédia"}',
        evidence: {
          pageUrl: "https://pt.wikipedia.org/",
          pageTitle: "Wikipédia",
          successfulSteps: 1,
        },
      }).decision
    ).toBe("complete");
  });
});

describe("Shopee parada prematura 2026-12-28", () => {
  const snap = '[1] button "Português (BR)" [2] button "English" [3] link "Entre" [4] button "Aceitar cookies" captcha';
  it("palavra captcha solta na home não é desafio", () => {
    expect(detectHumanChallenge({ text: snap, pageUrl: "https://shopee.com.br/", pageTitle: "Shopee Brasil" })).toBeNull();
  });
  it("idioma/home continua até login real, sem card", () => {
    const ev = evaluateBrowserObjective({ objective: "abra a Shopee e faça login", finalText: "Parei esperando você captcha", evidence: { pageUrl: "https://shopee.com.br/", pageTitle: "Shopee Brasil", snapshotText: snap, successfulSteps: 2, gateOpened: true } });
    expect(ev.decision).toBe("continue");
  });
  it("captcha visível e login real param", () => {
    expect(detectHumanChallenge({ text: "Confirme que você não é um robô" })).toContain("captcha");
    const ev = evaluateBrowserObjective({ objective: "abra a Shopee e faça login", finalText: "aguardando", evidence: { pageUrl: "https://shopee.com.br/buyer/login", snapshotText: '[1] input "Email" campo de senha', successfulSteps: 3, gateOpened: true } });
    expect(ev.decision).toBe("waiting_login");
  });
});

describe("motivo tipado e vazio sem máscara (fluxo completo 2026-12-28)", () => {
  it("SESSION_LIMIT/QUOTA classificam blocked nomeando a mensagem real", () => {
    expect(
      classifyRecovery({
        error: "SESSION_LIMIT",
        message: "O computador está aberto em outra conversa.",
      })
    ).toEqual({
      action: "blocked",
      reason: "O computador está aberto em outra conversa.",
    });
    expect(classifyRecovery({ error: "QUOTA_EXHAUSTED" }).action).toBe("blocked");
    expect(classifyRecovery({ error: "ELEMENT_NOT_FOUND" }).action).toBe(
      "retry_alternative"
    );
  });

  it("vazio do modelo com erro de tool nomeia o erro, nunca 'resposta vazia'", () => {
    const ev = evaluateBrowserObjective({
      objective: "abra a Shopee e entre",
      finalText: "",
      evidence: { successfulSteps: 0 },
      nudges: 3,
      maxNudges: 3,
      lastToolFailure: "O computador está aberto em outra conversa.",
    });
    expect(ev.decision).toBe("blocked");
    expect(ev.reason).toContain("outra conversa");
    expect(ev.reason).not.toContain("resposta vazia");
  });
});
