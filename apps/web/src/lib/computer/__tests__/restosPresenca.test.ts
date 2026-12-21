/**
 * Restos da bateria E — presença única nas três superfícies:
 * plataforma nomeada pelo host real, sem transitório "pronto/
 * desligado" com card esperando, pós-cancelamento sem ressuscitar
 * espera, termos internos humanizados e identidade estável.
 */
import { describe, expect, it } from "vitest";
import {
  deriveComputerPresence,
  gatePlatformLabel,
  plainComputerError,
  presenceObjectiveLabel,
  runOriginLabel,
} from "@/lib/computer/sessionPhase";
import { humanizeActivityText } from "@/lib/chat/humanizeActivity";
import {
  deriveBrowserCardView,
  deriveFloatingPresence,
  resolvePresenceIdentity,
} from "@/lib/chat/floatingPresence";
import { buildExecutionTimeline, humanizeExecutionText } from "@/lib/bots/executionTimeline";

describe("plataforma do gate — hostname inteiro, não subdomínio genérico", () => {
  it("dashboard.kiwify.com.br é Kiwify, nunca Dashboard", () => {
    expect(gatePlatformLabel("dashboard.kiwify.com.br")).toBe("Kiwify");
    expect(gatePlatformLabel("https://dashboard.kiwify.com.br/login")).toBe("Kiwify");
    expect(gatePlatformLabel("app.hotmart.com")).toBe("Hotmart");
    expect(gatePlatformLabel("login.mercadolivre.com.br")).toBe("Mercado Livre");
    expect(gatePlatformLabel("kiwify")).toBe("Kiwify");
  });

  it("desconhecida usa o rótulo registrável; só genérico não nomeia", () => {
    expect(gatePlatformLabel("painel.exemplo.com.br")).toBe("Exemplo");
    expect(gatePlatformLabel("dashboard")).toBeNull();
    expect(gatePlatformLabel("bot.plutao.internal")).toBeNull();
    expect(gatePlatformLabel(null)).toBeNull();
  });

  it("espera nomeia a Kiwify em label e computerLabel", () => {
    const p = deriveComputerPresence({
      status: "offline",
      gatePending: true,
      waitingLogin: true,
      gateKind: "login_password",
      gatePlatform: "dashboard.kiwify.com.br",
      runStatus: "waiting_user",
    });
    expect(p.label).toBe("esperando seu login na Kiwify");
    expect(p.computerLabel).toBe("esperando seu login na Kiwify");
    expect(p.label).not.toContain("Dashboard");
  });
});

describe("transitórios — primeira leitura não afirma pronto/desligado", () => {
  it("loaded=false sem sessão conhecida = verificando", () => {
    const p = deriveComputerPresence({ status: null, loaded: false });
    expect(p.label).toBe("verificando o estado…");
    expect(p.computerLabel).toBe("verificando");
    expect(p.live).toBe(false);
  });

  it("loaded=true sem nada = pronto para trabalhar (honesto)", () => {
    const p = deriveComputerPresence({ status: "offline", loaded: true });
    expect(p.label).toBe("pronto para trabalhar");
    expect(p.computerLabel).toBe("desligado");
  });

  it("card do navegador não aparece antes de ler sessão+gate", () => {
    const view = deriveBrowserCardView({
      sessionStatus: null,
      hasFrame: false,
      browserToolExecuting: false,
      loaded: false,
    });
    expect(view.visible).toBe(false);
  });

  it("card do navegador nomeia a espera mesmo com sessão fora do ar", () => {
    const view = deriveBrowserCardView({
      sessionStatus: "offline",
      hasFrame: false,
      browserToolExecuting: false,
      loaded: true,
      gatePending: true,
      waitingLogin: true,
      gateKind: "login_password",
      gatePlatform: "dashboard.kiwify.com.br",
      runStatus: "waiting_user",
    });
    expect(view.visible).toBe(true);
    expect(view.statusLabel).toContain("Kiwify");
    expect(view.statusLabel).not.toContain("Dashboard");
  });

  it("timeline da Execução não diz desligado antes de ler o gate", () => {
    const items = buildExecutionTimeline({
      computerStatus: "offline",
      presenceKnown: false,
      presence: null,
    });
    expect(items.some((i) => i.label.includes("Verificando"))).toBe(true);
    expect(items.some((i) => i.label.includes("desligado"))).toBe(false);
  });
});

describe("pós-cancelamento — espera encerrada não ressuscita", () => {
  const closed = { outcome: "cancelled", at: new Date().toISOString() };

  it("runStatus waiting_user velho + gate fechado = espera cancelada", () => {
    const p = deriveComputerPresence({
      status: "offline",
      gatePending: false,
      waitingLogin: false,
      runStatus: "waiting_user",
      lastGateClosed: closed,
    });
    expect(p.waitingLogin).toBe(false);
    expect(p.cancelledWait).toBe(true);
    expect(p.label).toBe("espera cancelada");
    expect(p.computerLabel).not.toContain("esperando");
  });

  it("gate novo pendente depois do cancelamento volta a esperar", () => {
    const p = deriveComputerPresence({
      status: "offline",
      gatePending: true,
      waitingLogin: true,
      gateKind: "login_code",
      gatePlatform: "dashboard.kiwify.com.br",
      runStatus: "waiting_user",
      lastGateClosed: closed,
    });
    expect(p.waitingLogin).toBe(true);
    expect(p.label).toContain("Kiwify");
  });

  it("cabeçalho flutuante não mostra aprovação após cancelar", () => {
    const presence = deriveFloatingPresence({
      sending: false,
      toolCalls: [],
      hasContent: true,
      pendingApprovals: 0,
      live: { status: "idle", phase: null, muted: false },
      browser: {
        status: "offline",
        gatePending: false,
        waitingLogin: true,
        gateKind: null,
        gatePlatform: "dashboard.kiwify.com.br",
        runStatus: "waiting_user",
        lastGateClosed: closed,
      },
    });
    expect(presence.kind).not.toBe("approval");
    expect(presence.label ?? "").not.toContain("esperando");
  });

  it("card do navegador pós-cancelamento não diz esperando", () => {
    const view = deriveBrowserCardView({
      sessionStatus: "ready",
      hasFrame: true,
      browserToolExecuting: false,
      loaded: true,
      gatePending: false,
      waitingLogin: false,
      runStatus: "running",
      lastGateClosed: closed,
    });
    expect(view.statusLabel).not.toContain("esperando seu login");
    expect(view.statusLabel).toContain("encerrada");
  });
});

describe("termos internos — humanização central", () => {
  const cases: Array<[string, string]> = [
    ["guardado no cofre do bot", "guardado com segurança"],
    ["checkpoint salvo, checkpoints antigos", "ponto de retomada"],
    ["fontes da ferramenta: 3", "fontes consultadas"],
    ["operações de escrita aguardando", "ações que alteram dados"],
    ["ferramentas disponíveis: browser_navigate", "recursos que posso usar"],
    ["esforço médio aplicado", "aplicado"],
    ["o modelo não respondeu neste passo", "não consegui concluir este passo"],
    ["servidor não confirmou a fila", "não foi confirmado"],
    ["comando fora da allowlist de terminal", "comandos permitidos no terminal"],
  ];
  for (const [raw, expected] of cases) {
    it(`"${raw}"`, () => {
      const out = humanizeActivityText(raw);
      expect(out.toLowerCase()).toContain(expected);
      expect(out).not.toMatch(
        /cofre|checkpoint|fontes da ferramenta|operações de escrita|ferramentas disponíveis|esforço médio|modelo não respondeu|servidor não confirmou|allowlist/i
      );
    });
  }

  it("erro cru com allowlist/cofre/servidor vira frase simples", () => {
    expect(plainComputerError("comando recusado: não está na allowlist")).toContain("permitidos");
    expect(plainComputerError("servidor não confirmou a execução")).toContain("confirmar");
    expect(plainComputerError("salvar no cofre falhou")).not.toContain("cofre");
  });

  it("timeline nomeia a plataforma do login, não o subdomínio", () => {
    const out = humanizeExecutionText(
      JSON.stringify({
        status: "WAITING_HUMAN_LOGIN",
        pageUrl: "https://dashboard.kiwify.com.br/login",
      })
    );
    expect(out).toContain("Kiwify");
    expect(out).not.toContain("dashboard");
  });
});

describe("identidade estável do cabeçalho", () => {
  it("fallback genérico não substitui nome específico", () => {
    const bot = { name: "Bot Loja", isBot: true };
    expect(resolvePresenceIdentity(bot, { name: "Pluto", isBot: false })).toBe(bot);
    expect(resolvePresenceIdentity(bot, { name: "Plutão", isBot: false })).toBe(bot);
    const jadiel = { name: "Jadiel", isBot: false };
    expect(resolvePresenceIdentity(jadiel, { name: "Conta Plutão", isBot: false })).toBe(jadiel);
  });

  it("nome específico novo e graça esgotada substituem", () => {
    const bot = { name: "Bot Loja", isBot: true };
    expect(resolvePresenceIdentity(bot, { name: "Nix", isBot: false }).name).toBe("Nix");
    expect(resolvePresenceIdentity(bot, { name: "Plutão", isBot: false }, true).name).toBe("Plutão");
  });
});

describe("restos 347 — origem cruzando superfície e fantasma antigo", () => {
  it("source=bot + conversa diferente nomeia tarefa do chat principal", () => {
    expect(
      runOriginLabel({
        source: "bot",
        runConversationId: "conv-principal",
        currentConversationId: "conv-sala",
      })
    ).toBe("tarefa do chat principal");
    expect(
      presenceObjectiveLabel("ver produtos na Kiwify", "tarefa do chat principal")
    ).toBe("tarefa do chat principal: ver produtos na Kiwify");
  });

  it("mesma conversa ou source=conversation não inventa origem", () => {
    expect(
      runOriginLabel({
        source: "bot",
        runConversationId: "conv-sala",
        currentConversationId: "conv-sala",
      })
    ).toBeNull();
    expect(
      runOriginLabel({
        source: "conversation",
        runConversationId: "conv-outra",
        currentConversationId: "conv-sala",
      })
    ).toBeNull();
    expect(presenceObjectiveLabel("ver produtos", null)).toBe("ver produtos");
    expect(presenceObjectiveLabel(null, null)).toBeNull();
  });

  it("cancelado há mais de 15min sem passo continua fantasma (hasStep=false)", () => {
    const p = deriveComputerPresence({
      status: "offline",
      loaded: true,
      gatePending: false,
      runStatus: "running",
      lastGateClosed: {
        outcome: "cancelled",
        at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      },
      hasStepAfterGateClose: false,
    });
    expect(p.cancelledWait).toBe(true);
    expect(p.executing).toBe(false);
    expect(p.label).toBe("espera cancelada");
  });
});
