import { describe, expect, it } from "vitest";
import {
  deriveBrowserCardView,
  deriveFloatingPresence,
  hasExecutingBrowserTool,
  type PresenceInput,
} from "../floatingPresence";

const base: PresenceInput = {
  sending: false,
  toolCalls: [],
  hasContent: false,
  pendingApprovals: 0,
  live: { status: "idle", phase: null, muted: false },
  browser: null,
};

describe("deriveFloatingPresence", () => {
  it("ocioso sem atividade real: minimiza, sem rótulo inventado", () => {
    const presence = deriveFloatingPresence(base);
    expect(presence).toMatchObject({ kind: "idle", label: null, active: false });
  });

  it("pensando durante streaming, com passo real do modelo", () => {
    const presence = deriveFloatingPresence({
      ...base,
      sending: true,
      latestReasoning: "Verificando memória do usuário",
    });
    expect(presence).toMatchObject({
      kind: "thinking",
      label: "Verificando memória do usuário",
      avatarState: "thinking",
      active: true,
    });
  });

  it("ferramenta em execução é nomeada pelo provedor real", () => {
    const presence = deriveFloatingPresence({
      ...base,
      sending: true,
      toolCalls: [{ provider: "github", status: "executing", capability: "prs_get" }],
    });
    expect(presence.kind).toBe("tool");
    expect(presence.detail).toBe("GitHub");
    expect(presence.active).toBe(true);
  });

  it("ação de navegador no turno vira estado de navegador", () => {
    const toolCalls = [
      { provider: "browser", status: "executing" as const, capability: "navigate" },
    ];
    expect(hasExecutingBrowserTool(toolCalls)).toBe(true);
    expect(deriveFloatingPresence({ ...base, sending: true, toolCalls })).toMatchObject({
      kind: "browser",
      label: "Usando o navegador",
    });
  });

  it("aprovação pendente vence qualquer outro estado", () => {
    const presence = deriveFloatingPresence({
      ...base,
      sending: true,
      pendingApprovals: 1,
      live: { status: "live", phase: "falando", muted: false },
    });
    expect(presence).toMatchObject({ kind: "approval", label: "Aguardando sua aprovação" });
  });

  it("gate pendente no turno também é aprovação", () => {
    const presence = deriveFloatingPresence({
      ...base,
      toolCalls: [{ provider: "github", status: "GATE_PENDING", capability: "merge" }],
    });
    expect(presence.kind).toBe("approval");
  });

  it("Live: ouvindo, falando e mutado vêm da fase real", () => {
    expect(
      deriveFloatingPresence({ ...base, live: { status: "live", phase: "ouvindo", muted: false } })
    ).toMatchObject({ kind: "listening", avatarState: "listening" });
    expect(
      deriveFloatingPresence({ ...base, live: { status: "live", phase: "falando", muted: false } })
    ).toMatchObject({ kind: "speaking", avatarState: "speaking" });
    expect(
      deriveFloatingPresence({ ...base, live: { status: "live", phase: "ouvindo", muted: true } })
    ).toMatchObject({ kind: "muted", avatarState: "muted" });
    expect(
      deriveFloatingPresence({ ...base, live: { status: "connecting", phase: null, muted: false } })
    ).toMatchObject({ kind: "connecting", active: true });
  });

  it("sessão de navegador pronta fora de turno: no navegador / aguardando você", () => {
    expect(
      deriveFloatingPresence({ ...base, browser: { status: "ready", controller: "agent" } })
    ).toMatchObject({ kind: "browser", label: "No navegador" });
    expect(
      deriveFloatingPresence({ ...base, browser: { status: "ready", controller: "human" } })
    ).toMatchObject({ kind: "browser", label: "Aguardando você no navegador" });
    expect(
      deriveFloatingPresence({ ...base, browser: { status: "creating", controller: null } })
    ).toMatchObject({ kind: "browser", label: "Abrindo o navegador…" });
  });

  it("sessão encerrada não mantém presença ativa", () => {
    expect(
      deriveFloatingPresence({ ...base, browser: { status: "closed", controller: null } }).kind
    ).toBe("idle");
  });
});

describe("deriveBrowserCardView", () => {
  it("sem sessão e sem ação de navegador: card escondido", () => {
    expect(
      deriveBrowserCardView({
        sessionStatus: null,
        hasFrame: false,
        browserToolExecuting: false,
      }).visible
    ).toBe(false);
    expect(
      deriveBrowserCardView({
        sessionStatus: "closed",
        hasFrame: true,
        browserToolExecuting: false,
      }).visible
    ).toBe(false);
  });

  it("sessão pronta sem quadro: aguardando tela honesto, sem prévia falsa", () => {
    const view = deriveBrowserCardView({
      sessionStatus: "ready",
      controller: "agent",
      hasFrame: false,
      browserToolExecuting: false,
    });
    expect(view).toMatchObject({
      visible: true,
      statusLabel: "Sessão pronta · agente no controle",
      hasFrame: false,
      framePlaceholder: "Aguardando tela do navegador…",
    });
  });

  it("sessão pronta com quadro real e usuário no controle", () => {
    const view = deriveBrowserCardView({
      sessionStatus: "ready",
      controller: "human",
      hasFrame: true,
      browserToolExecuting: false,
    });
    expect(view.statusLabel).toBe("Sessão pronta · você no controle");
    expect(view.hasFrame).toBe(true);
    expect(view.framePlaceholder).toBe("");
  });

  it("ação de navegador antes da sessão confirmar: card aparece abrindo", () => {
    const view = deriveBrowserCardView({
      sessionStatus: null,
      hasFrame: false,
      browserToolExecuting: true,
    });
    expect(view.visible).toBe(true);
    expect(view.statusLabel).toBe("Usando o navegador…");
  });
});
