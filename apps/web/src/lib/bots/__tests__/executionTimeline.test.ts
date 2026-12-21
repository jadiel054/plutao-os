import { describe, expect, it } from "vitest";
import { buildExecutionTimeline, humanizeExecutionText } from "../executionTimeline";

describe("executionTimeline (PR3)", () => {
  it("ACTION_OK vira frase, nunca JSON cru", () => {
    const out = humanizeExecutionText('{"status":"ACTION_OK","pageTitle":"Kiwify","pageUrl":"https://kiwify.com.br/"}');
    expect(out).toContain("Kiwify"); expect(out).not.toContain("ACTION_OK"); expect(out).not.toContain("{");
  });
  it("WAITING_HUMAN_LOGIN explica card seguro", () => {
    const out = humanizeExecutionText('{"status":"WAITING_HUMAN_LOGIN","pageUrl":"https://kiwify.com.br/login"}');
    expect(out).toContain("card seguro"); expect(out).not.toContain("WAITING_HUMAN_LOGIN");
  });
  it("URL longa vira host+caminho curto, sem query/token (bateria 2026-12-20)", () => {
    const long = "https://dashboard.kiwify.com.br/produtos?token=segredo123&next=%2Fcheckout";
    const out = humanizeExecutionText(
      JSON.stringify({ status: "ACTION_OK", pageTitle: "Produtos", pageUrl: long })
    );
    expect(out).toContain("dashboard.kiwify.com.br/produtos");
    expect(out).not.toContain("segredo123");
    expect(out).not.toContain("https://");
    const plain = humanizeExecutionText(`navegou para ${long} e leu a tela`);
    expect(plain).toContain("kiwify/produtos");
    expect(plain).not.toContain("dashboard.");
    expect(plain).not.toContain("segredo123");
  });
  it("timeline junta missão, evidência e computador", () => {
    const items = buildExecutionTimeline({
      missions: [{ objective: "Ver produtos", status: "RUNNING", evidenceCount: 2, updatedAt: "2026-12-18T00:00:00Z" }],
      computerStatus: "ready",
      messages: [{ role: "assistant", content: '{"status":"ACTION_OK","pageTitle":"Kiwify"}' }],
    });
    expect(items.length).toBe(3);
    expect(JSON.stringify(items)).not.toContain("ACTION_OK");
  });
});

describe("buildExecutionTimeline — estado real (bateria 2026-12-19)", () => {
  it("creating é ligando, nunca desligado; passos reais dos eventos entram", () => {
    const items = buildExecutionTimeline({
      computerStatus: "creating",
      events: [
        {
          source: "computer",
          type: "state_update",
          payload: {
            computer: true,
            state: "waiting_human",
            checkpoint: {
              objective: "entrar na Kiwify",
              currentStep: "aguardando login",
              completedActions: ["navegou para https://kiwify.com.br", 'clicou em "Entrar"'],
            },
          },
          createdAt: "2026-12-19T23:30:00Z",
        },
      ],
    });
    const labels = items.map((i) => i.label);
    expect(labels).toContain("Computador ligando");
    expect(labels).not.toContain("Computador desligado");
    expect(items.some((i) => i.detail.includes('clicou em "Entrar"'))).toBe(true);
    expect(labels).toContain("Esperando você");
  });
});

describe("buildExecutionTimeline — presença do run/gate", () => {
  it("esperando login vence computador desligado e nomeia a plataforma", () => {
    const items = buildExecutionTimeline({
      computerStatus: "offline",
      presence: {
        runStatus: "waiting_user", waitingLogin: true, gateKind: "login_password",
        gatePlatform: "kiwify", objective: "entrar na Kiwify", since: "2026-12-20T12:00:00Z",
      },
    });
    expect(items[0]?.label).toBe("Esperando seu login na Kiwify");
    expect(JSON.stringify(items)).not.toContain("Computador desligado");
  });

  it("fantasma pós-cancelamento não vira trabalhando", () => {
    const items = buildExecutionTimeline({
      computerStatus: "ready",
      presence: {
        runStatus: "running",
        lastGateClosed: { outcome: "cancelled", at: new Date(Date.now() - 60_000).toISOString() },
      },
    });
    expect(items.some((i) => i.label === "Espera cancelada")).toBe(true);
    expect(JSON.stringify(items)).not.toContain("Trabalhando no navegador");
  });
});
