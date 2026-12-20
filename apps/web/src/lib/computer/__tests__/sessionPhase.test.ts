import { describe, expect, it } from "vitest";
import {
  computerSessionPhase,
  deriveComputerPresence,
  formatRemaining,
  plainComputerError,
} from "../sessionPhase";
import { sessionLeaseExpiresAt } from "../providers/browserless";

describe("computerSessionPhase — estado único da tela", () => {
  it("offline/closed/expired = desligado, pode ligar, não pode encerrar", () => {
    for (const status of ["offline", "closed", "expired", null, undefined]) {
      const info = computerSessionPhase({ status });
      expect(info.phase).toBe("desligado");
      expect(info.label).toBe("desligado");
      expect(info.canStart).toBe(true);
      expect(info.canStop).toBe(false);
    }
  });

  it("creating = inicializando e pode encerrar (nunca 'sem sessão ativa')", () => {
    const info = computerSessionPhase({ status: "creating", sessionId: "s1" });
    expect(info.phase).toBe("inicializando");
    expect(info.canStart).toBe(false);
    expect(info.canStop).toBe(true);
  });

  it("ready = ao vivo; reconnecting = reconectando", () => {
    expect(computerSessionPhase({ status: "ready" }).phase).toBe("ao-vivo");
    expect(computerSessionPhase({ status: "reconnecting" }).phase).toBe("reconectando");
  });

  it("error = erro com nova tentativa; encerrar só se há sessão", () => {
    expect(computerSessionPhase({ status: "error" }).canStop).toBe(false);
    const withSession = computerSessionPhase({ status: "error", sessionId: "s1" });
    expect(withSession.phase).toBe("erro");
    expect(withSession.canStart).toBe(true);
    expect(withSession.canStop).toBe(true);
  });

  it("falha de consulta vence qualquer status", () => {
    const info = computerSessionPhase({ status: "ready", sessionError: "SESSION_LOOKUP_FAILED" });
    expect(info.phase).toBe("erro");
    expect(info.canStart).toBe(false);
  });
});

describe("plainComputerError — sem termo interno na tela", () => {
  it("esconde nome de variável e infraestrutura", () => {
    expect(plainComputerError("navegador hospedado exige a chave KERNEL_API_KEY configurada")).toBe(
      "O navegador hospedado não está configurado no servidor."
    );
    expect(plainComputerError("control plane indisponível (tabela computer_sessions ausente ou Neon inacessível)")).not.toMatch(
      /Neon|computer_sessions|control plane/
    );
    expect(plainComputerError("SESSION_NOT_FOUND")).not.toMatch(/SESSION_NOT_FOUND/);
  });

  it("mantém mensagem já em português simples", () => {
    expect(plainComputerError("Este bot já tem uma sessão ativa.")).toBe(
      "Este bot já tem uma sessão ativa."
    );
    expect(plainComputerError(null)).toBeNull();
    expect(plainComputerError("  ")).toBeNull();
  });
});

describe("sessionLeaseExpiresAt — prazo duro, sem morte aos 30s", () => {
  it("é criação + duração máxima (30 min no hospedado)", () => {
    const created = 1_700_000_000_000;
    expect(sessionLeaseExpiresAt(created, 30 * 60 * 1000)).toBe(created + 30 * 60 * 1000);
    // 45s depois de abrir a sessão continua dentro do prazo.
    expect(created + 45_000).toBeLessThan(sessionLeaseExpiresAt(created, 30 * 60 * 1000));
  });

  it("respeita piso de 10s", () => {
    expect(sessionLeaseExpiresAt(1000, 1)).toBe(11_000);
  });
});

describe("formatRemaining", () => {
  it("formata minutos e segundos", () => {
    expect(formatRemaining(30_000)).toBe("menos de 1 min");
    expect(formatRemaining(120_000)).toBe("2 min");
    expect(formatRemaining(125_000)).toBe("2 min 5s");
  });
});

describe("plainComputerError — CDP em português simples", () => {
  it("não expõe termo interno", () => {
    expect(plainComputerError("conexão CDP perdida")).toContain("reconectando");
  });
});

describe("plainComputerError — sem termo interno (bateria 2026-12-19)", () => {
  it("timeout e outra instância viram linguagem clara com recuperação", () => {
    expect(plainComputerError("Navigation timeout of 30000 ms exceeded")).toContain("demorou demais");
    expect(plainComputerError("canal vivo em outra instância")).toContain("reconectando");
    expect(plainComputerError("network error")).toContain("demorou demais");
  });
});

describe("deriveComputerPresence + erro claro (bateria 3)", () => {
  it("quadro recente vence poll offline: nunca desligado falso", () => {
    const presence = deriveComputerPresence({
      status: "offline",
      frameAt: 10_000,
      now: 12_000,
      controller: "agent",
    });
    expect(presence.live).toBe(true);
    expect(presence.label).toContain("reconectando");
    expect(presence.computerLabel).toBe("reconectando");
    expect(presence.agentInControl).toBe(true);
  });

  it("executando sem missão não vira nenhuma missão nem pronto", () => {
    const presence = deriveComputerPresence({
      status: "ready",
      executing: true,
      hasMission: false,
      controller: "agent",
    });
    expect(presence.label).toBe("trabalhando no navegador");
    expect(presence.missionLabel).toBe("Tarefa desta conversa");
  });

  it("sem sessão viva, agente não está no controle", () => {
    const presence = deriveComputerPresence({ status: "offline", controller: "agent" });
    expect(presence.agentInControl).toBe(false);
    expect(presence.label).toBe("pronto para trabalhar");
  });

  it("erro de modelo cru vira frase clara sem termo interno", () => {
    const plain = plainComputerError(
      "error — falha na chamada ao modelo: Tool choice is none, but model called a tool"
    );
    expect(plain).toContain("modelo não respondeu");
    expect(plain).not.toContain("Tool choice");
  });
});

describe("presença única do run — R8 (Fatia D)", () => {
  it("gate pendente vence sessão pronta: esperando login, nunca 'no navegador'", () => {
    const presence = deriveComputerPresence({
      status: "ready",
      controller: "agent",
      runStatus: "waiting_user",
      waitingLogin: true,
      gateKind: "login_password",
    });
    expect(presence.label).toBe("esperando seu login");
    expect(presence.waitingLogin).toBe(true);
    expect(presence.tone).toBe("waiting");
  });

  it("login manual nomeado", () => {
    expect(
      deriveComputerPresence({ status: "ready", gateKind: "manual_login" }).label
    ).toBe("esperando seu login manual");
  });

  it("erro de sessão com quadro recente/run executando é reconectando, não falha", () => {
    const withFrame = deriveComputerPresence({
      status: "error",
      frameAt: 10_000,
      now: 12_000,
      controller: "agent",
    });
    expect(withFrame.computerLabel).toBe("reconectando");
    expect(withFrame.label).not.toContain("falha");
    const running = deriveComputerPresence({
      status: "error",
      runStatus: "running",
      controller: "agent",
    });
    expect(running.label).toBe("trabalhando no navegador");
    expect(running.computerLabel).toBe("reconectando");
  });

  it("falha só sem quadro e sem run, nomeada com saída", () => {
    const presence = deriveComputerPresence({ status: "error", controller: "agent" });
    expect(presence.tone).toBe("error");
    expect(presence.label).toContain("pode ligar de novo");
    expect(presence.agentInControl).toBe(false);
  });

  it("você no controle vence trabalhando; controle único", () => {
    const presence = deriveComputerPresence({
      status: "ready",
      controller: "human",
      runStatus: "takeover",
      executing: true,
    });
    expect(presence.label).toBe("você no controle");
    expect(presence.humanInControl).toBe(true);
    expect(presence.agentInControl).toBe(false);
    expect(presence.controllerLabel).toBe("você no controle");
  });

  it("sem sessão e sem run: pronto, computador desligado honesto", () => {
    const presence = deriveComputerPresence({ status: "offline", controller: "agent" });
    expect(presence.label).toBe("pronto para trabalhar");
    expect(presence.computerLabel).toBe("desligado");
    expect(presence.live).toBe(false);
  });
});
