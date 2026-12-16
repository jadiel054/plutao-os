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
  if (browser?.status === "creating" || browser?.status === "reconnecting") {
    return {
      kind: "browser",
      label: browser.status === "creating" ? "Abrindo o navegador…" : "Reconectando o navegador…",
      avatarState: "thinking",
      active: true,
    };
  }
  if (browser?.status === "ready" && !sending) {
    return {
      kind: "browser",
      label:
        browser.controller === "human"
          ? "Aguardando você no navegador"
          : "No navegador",
      avatarState: "idle",
      active: true,
    };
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
  browserToolExecuting: boolean;
}): BrowserCardView {
  const { sessionStatus, controller, hasFrame, browserToolExecuting } = input;
  const liveSession =
    sessionStatus === "creating" ||
    sessionStatus === "ready" ||
    sessionStatus === "reconnecting";

  if (!liveSession && !browserToolExecuting) {
    return { visible: false, statusLabel: "", hasFrame: false, framePlaceholder: "" };
  }

  let statusLabel: string;
  if (sessionStatus === "creating") statusLabel = "Abrindo a sessão…";
  else if (sessionStatus === "reconnecting") statusLabel = "Reconectando a sessão…";
  else if (sessionStatus === "ready") {
    statusLabel =
      controller === "human"
        ? "Sessão pronta · você no controle"
        : controller === "unknown"
          ? "Sessão pronta · confirmando o controle…"
          : "Sessão pronta · agente no controle";
  } else {
    // Ação de navegador no turno, sessão ainda não confirmada pelo poll.
    statusLabel = "Usando o navegador…";
  }

  return {
    visible: true,
    statusLabel,
    hasFrame,
    framePlaceholder: hasFrame ? "" : "Aguardando tela do navegador…",
  };
}
