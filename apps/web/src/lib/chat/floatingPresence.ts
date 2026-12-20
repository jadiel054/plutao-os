/**
 * Presença flutuante do agente no topo do chat (referências do Jadiel,
 * 2026-12-15): avatar grande sobrepondo a conversa + pílula com o nome
 * que o usuário deu ao agente e o estado de atividade AO VIVO.
 *
 * Honestidade: cada estado vem de um evento real já existente no chat —
 * streaming/tool calls (deriveAgentActivity), gates pendentes, store do
 * Live (ouvindo/pensando/falando/mutado) e sessão real do navegador.
 * Sem atividade real = ocioso (a UI minimiza, nunca inventa tarefa).
 */
import { deriveAgentActivity, type ActivityToolCall } from "./activityState";
import { deriveComputerPresence } from "@/lib/computer/sessionPhase";
import { providerDisplayName } from "./toolLogos";
import type { PersonaAvatarState } from "@/components/personalization/PersonaAvatar";

export type PresenceKind =
  | "idle"
  | "thinking"
  | "tool"
  | "browser"
  | "approval"
  | "listening"
  | "speaking"
  | "muted"
  | "connecting";

export type FloatingPresence = {
  kind: PresenceKind;
  /** Linha de atividade da pílula; null no ocioso (só o nome aparece). */
  label: string | null;
  /** Detalhe curto (ex.: ferramenta nomeada) exibido após o rótulo. */
  detail?: string;
  avatarState: PersonaAvatarState;
  /** true quando há atividade real — a UI expande; ocioso minimiza. */
  active: boolean;
};

export type PresenceLiveInput = {
  status: "idle" | "connecting" | "live" | "error";
  phase: "ouvindo" | "pensando" | "falando" | null;
  muted: boolean;
};

export type PresenceBrowserInput = {
  /** Status real da sessão (creating/ready/reconnecting/…); null = sem sessão. */
  status: string | null;
  controller?: "agent" | "human" | "unknown" | null;
  frameAt?: number | null;
  /** Gate de login pendente do run (Fatia D: presença lê o gate). */
  waitingLogin?: boolean;
  gateKind?: string | null;
  gatePlatform?: string | null;
  runStatus?: string | null;
  lastGateClosed?: { outcome: string; at: string } | null;
} | null;

export type PresenceInput = {
  sending: boolean;
  /** Tool calls da última mensagem do assistente (turno corrente). */
  toolCalls: ActivityToolCall[];
  hasContent: boolean;
  latestReasoning?: string;
  /** Gates aguardando decisão do usuário (barra de aprovação). */
  pendingApprovals: number;
  live: PresenceLiveInput;
  browser: PresenceBrowserInput;
};

const IDLE: FloatingPresence = {
  kind: "idle",
  label: null,
  avatarState: "idle",
  active: false,
};

function isBrowserTool(tool: ActivityToolCall): boolean {
  const hay = `${tool.provider} ${tool.capability ?? ""}`.toLowerCase();
  return (
    hay.includes("browser") ||
    hay.includes("navegador") ||
    hay.includes("computer") ||
    hay.includes("computador")
  );
}

/** true quando o turno corrente está executando uma ação de navegador. */
export function hasExecutingBrowserTool(toolCalls: ActivityToolCall[]): boolean {
  return toolCalls.some(
    (t) => (t.status === "executing" || t.status === "approved") && isBrowserTool(t)
  );
}

export function deriveFloatingPresence(input: PresenceInput): FloatingPresence {
  const { sending, toolCalls, pendingApprovals, live, browser } = input;

  // 1) Aprovação pendente é o estado mais urgente: o agente está parado
  //    esperando o usuário (gate no turno ou barra de aprovação).
  // Gate de login pendente vence tudo: é a espera real do run, não
  // "No navegador" genérico (contradição da bateria C).
  if (browser?.waitingLogin) {
    const presence = deriveComputerPresence({
      status: browser.status,
      controller: browser.controller,
      frameAt: browser.frameAt,
      waitingLogin: true,
      gateKind: browser.gateKind,
      gatePlatform: browser.gatePlatform,
      runStatus: browser.runStatus,
    });
    return {
      kind: "approval",
      label: presence.label.charAt(0).toUpperCase() + presence.label.slice(1),
      avatarState: "idle",
      active: true,
    };
  }
  const gatePending =
    pendingApprovals > 0 || toolCalls.some((t) => t.status === "GATE_PENDING");
  if (gatePending) {
    return {
      kind: "approval",
      label: "Aguardando sua aprovação",
      avatarState: "idle",
      active: true,
    };
  }

  // 2) Live: fase real publicada pelo motor de voz.
  if (live.status === "connecting") {
    return { kind: "connecting", label: "Conectando a voz…", avatarState: "thinking", active: true };
  }
  if (live.status === "live") {
    if (live.muted) {
      return { kind: "muted", label: "Microfone mutado", avatarState: "muted", active: true };
    }
    if (live.phase === "falando") {
      return { kind: "speaking", label: "Falando…", avatarState: "speaking", active: true };
    }
    if (live.phase === "pensando") {
      return { kind: "thinking", label: "Pensando…", avatarState: "thinking", active: true };
    }
    // ouvindo (grátis) ou realtime sem fase: está escutando de verdade.
    return { kind: "listening", label: "Ouvindo… pode falar", avatarState: "listening", active: true };
  }

  // 3) Ferramenta em execução, nomeada pelo provedor real.
  const executing = toolCalls.find(
    (t) => t.status === "executing" || t.status === "approved"
  );
  if (executing) {
    if (isBrowserTool(executing)) {
      return {
        kind: "browser",
        label: "Usando o navegador",
        avatarState: "thinking",
        active: true,
      };
    }
    const activity = deriveAgentActivity(toolCalls, sending, input.hasContent, input.latestReasoning);
    return {
      kind: "tool",
      label: activity?.label ?? "Executando ferramentas",
      detail: providerDisplayName(executing.provider),
      avatarState: "thinking",
      active: true,
    };
  }

  // 4) Sessão de navegador viva fora de um turno (o agente está lá,
  //    ou esperando o usuário devolver o controle).
  if (browser && !sending) {
    const presence = deriveComputerPresence({
      status: browser.status,
      controller: browser.controller,
      frameAt: browser.frameAt,
      runStatus: browser.runStatus,
      lastGateClosed: browser.lastGateClosed,
    });
    if (presence.live && presence.tone !== "idle") {
      return {
        kind: "browser",
        label:
          presence.label === "você no controle"
            ? "Aguardando você no navegador"
            : presence.label.charAt(0).toUpperCase() + presence.label.slice(1),
        avatarState: presence.tone === "working" ? "thinking" : "idle",
        active: true,
      };
    }
  }

  // 5) Streaming sem ferramenta: pensando/gerando, com o passo real do
  //    modelo quando ele declarou um.
  if (sending) {
    const activity = deriveAgentActivity(toolCalls, true, input.hasContent, input.latestReasoning);
    return {
      kind: "thinking",
      label: activity?.label ?? "Trabalhando…",
      avatarState: "thinking",
      active: true,
    };
  }

  return IDLE;
}

/* ------------------------------------------------------------------ */
/* Card do navegador no chat                                           */
/* ------------------------------------------------------------------ */

export type BrowserCardView = {
  /** Mostrar o card? Só com sessão viva ou ação de navegador no turno. */
  visible: boolean;
  /** Linha de estado real sob o título "Navegador". */
  statusLabel: string;
  /** true quando já existe quadro real para a prévia. */
  hasFrame: boolean;
  /** Texto honesto da prévia quando ainda não há quadro. */
  framePlaceholder: string;
};

export function deriveBrowserCardView(input: {
  sessionStatus: string | null;
  controller?: "agent" | "human" | "unknown" | null;
  hasFrame: boolean;
  frameAt?: number | null;
  browserToolExecuting: boolean;
  waitingLogin?: boolean;
  gateKind?: string | null;
  gatePlatform?: string | null;
  runStatus?: string | null;
  lastGateClosed?: { outcome: string; at: string } | null;
}): BrowserCardView {
  const { sessionStatus, controller, hasFrame, browserToolExecuting } = input;
  const presence = deriveComputerPresence({
    status: sessionStatus,
    controller,
    frameAt:
      sessionStatus === "closed" || sessionStatus === "offline" || sessionStatus === "expired"
        ? null
        : (input.frameAt ?? (hasFrame ? Date.now() : null)),
    executing: browserToolExecuting,
    waitingLogin: input.waitingLogin,
    gateKind: input.gateKind,
    gatePlatform: input.gatePlatform,
    runStatus: input.runStatus,
    lastGateClosed: input.lastGateClosed,
  });

  if (!presence.live && !browserToolExecuting) {
    return { visible: false, statusLabel: "", hasFrame: false, framePlaceholder: "" };
  }

  const statusLabel = presence.waitingLogin
    ? `${presence.label.charAt(0).toUpperCase() + presence.label.slice(1)} no navegador`
    : !sessionStatus && browserToolExecuting
      ? "Usando o navegador…"
      : presence.computerLabel === "conectado"
      ? `Sessão pronta · ${presence.controllerLabel}`
      : presence.label.charAt(0).toUpperCase() + presence.label.slice(1);

  return {
    visible: true,
    statusLabel,
    hasFrame,
    framePlaceholder: hasFrame ? "" : "Aguardando tela do navegador…",
  };
}
