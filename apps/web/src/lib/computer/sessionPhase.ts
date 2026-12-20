/**
 * Estado ÚNICO e honesto da sessão do computador para a tela.
 *
 * O servidor devolve status crus (creating/ready/reconnecting/closed/
 * expired/error/offline). A tela nunca mistura fontes: badge, texto do
 * corpo e botões derivam TODOS desta fase — nada de "sem sessão ativa"
 * no selo, "ocioso" no corpo e "inicializando" no aviso ao mesmo tempo
 * (achado do reteste profundo de 2026-12-15).
 */

export type ComputerSessionPhase =
  | "desligado"
  | "inicializando"
  | "ao-vivo"
  | "reconectando"
  | "erro";

export type ComputerPhaseInfo = {
  phase: ComputerSessionPhase;
  /** Rótulo curto do selo. */
  label: string;
  /** Pode ligar (sem sessão ou após erro/expiração). */
  canStart: boolean;
  /** Pode encerrar (existe sessão para fechar). */
  canStop: boolean;
};

export function computerSessionPhase(input: {
  status: string | null | undefined;
  sessionId?: string | null;
  sessionError?: string | null;
  error?: string | null;
}): ComputerPhaseInfo {
  const status = (input.status ?? "offline").toLowerCase();
  if (input.sessionError) {
    return { phase: "erro", label: "falha ao consultar", canStart: false, canStop: false };
  }
  switch (status) {
    case "creating":
      return { phase: "inicializando", label: "inicializando", canStart: false, canStop: true };
    case "ready":
      return { phase: "ao-vivo", label: "conectado", canStart: false, canStop: true };
    case "reconnecting":
      return { phase: "reconectando", label: "reconectando", canStart: false, canStop: true };
    case "error":
      return {
        phase: "erro",
        label: "erro",
        canStart: true,
        canStop: Boolean(input.sessionId),
      };
    case "closed":
    case "expired":
    case "offline":
    default:
      return { phase: "desligado", label: "desligado", canStart: true, canStop: false };
  }
}

/**
 * Mensagem de erro segura para a tela: nunca expõe nome de variável de
 * ambiente, código interno ou termo de infraestrutura. O detalhe técnico
 * fica no servidor (log); a pessoa vê a causa em português simples.
 */
export function plainComputerError(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;
  if (/KERNEL_API_KEY|PLUTAO_COMPUTER_PROVIDER|BROWSERLESS|MODEL_API_KEY|computer_sessions|Neon|control plane|lease|worker|scraper/i.test(text)) {
    if (/chave|token|configurad/i.test(text)) {
      return "O navegador hospedado não está configurado no servidor.";
    }
    return "O computador não respondeu como esperado. Tente novamente.";
  }
  if (/CDP|Chromium remoto|CHANNEL_BUSY|outra instância|outra janela|canal vivo/i.test(text)) {
    return "A tela ainda está se reconectando — aguarde alguns segundos que ela volta sozinha; se não voltar, tente de novo.";
  }
  if (/tool choice is none|called a tool|falha na chamada ao modelo/i.test(text)) {
    return "O modelo não respondeu neste passo — segui com a página que já tinha aberto.";
  }
  if (/timeout|timed out|tempo esgotado|network error|failed to fetch/i.test(text)) {
    return "A página demorou demais para responder e nada foi concluído. Tente de novo — se repetir, o site pode estar lento ou bloqueando o acesso.";
  }
  if (/PERSISTENCE_UNAVAILABLE|persistência|durável indisponível/i.test(text)) {
    return "Não consegui confirmar o estado do computador agora, então nada foi executado. Tente de novo em instantes.";
  }
  if (/SESSION_(UNAVAILABLE|NOT_FOUND|CLOSED|EXPIRED)/i.test(text)) {
    return "A sessão do navegador caiu e não consegui reconectar neste passo. Ligue o computador de novo ou peça para continuar que eu reabro e retomo o objetivo.";
  }
  if (/^[A-Z][A-Z0-9_]+(\s*[—:-]\s*.*)?$/.test(text) && /_/.test(text.split(/[\s—:-]/)[0])) {
    return "O computador não respondeu como esperado neste passo. Tente de novo — o objetivo ficou salvo para retomar.";
  }
  if (/^[A-Z][A-Z0-9_]+$/.test(text)) {
    return "O computador não respondeu como esperado. Tente novamente.";
  }
  return text;
}

/** Tempo restante legível (mm:ss ou "menos de 1 min"). */
export function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  if (totalSeconds < 60) return "menos de 1 min";
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds}s`;
}

/**
 * Presença derivada ÚNICA (Fatia D): função pura de
 * (run.status, gate pendente, lease/controller durável, sessão, quadro).
 * Avatar, sala, Escritório, chat, Execução, timeline e quadro projetam
 * TODOS daqui — se duas telas discordam, é bug de projeção (plano §4.1).
 * Antes cada superfície derivava por conta própria de polls/fontes
 * diferentes e esta função não tinha chamador em produção (bateria C:
 * "estado: erro" + "CONECTADO/agente no controle", "No navegador" +
 * "sem bot da conversa", DESLIGADO com quadro vivo).
 *
 * Precedência (uma verdade só):
 *   gate pendente > você no controle > run executando >
 *   abrindo/reconectando (quadro recente vence poll offline/erro) >
 *   no navegador > falha nomeada > pronto para trabalhar.
 * "erro" nunca coexiste com quadro recente nem com run executando:
 * nesse caso a leitura é "reconectando", não falha.
 */
export type PresenceTone = "waiting" | "working" | "live" | "human" | "error" | "idle";

export type ComputerPresence = {
  live: boolean;
  /** Rótulo único de presença (avatar/sala/Escritório/chat). */
  label: string;
  tone: PresenceTone;
  agentInControl: boolean;
  humanInControl: boolean;
  waitingLogin: boolean;
  /** Rótulo do computador (quadro/painel): conectado/reconectando/desligado/falha. */
  computerLabel: string;
  /** Rótulo de controle (quadro/painel): agente/você/confirmando. */
  controllerLabel: string;
  missionLabel: string | null;
};

export type PresenceInput = {
  /** Status da sessão do computador (creating/ready/reconnecting/error/offline…). */
  status?: string | null;
  sessionId?: string | null;
  /** Controller DURÁVEL (lease) — nunca o derivado de eventos. */
  controller?: string | null;
  frameAt?: number | null;
  now?: number;
  /** Turno local executando (chat/sala) — soma ao run, não o substitui. */
  executing?: boolean;
  waitingLogin?: boolean;
  /** Kind do gate pendente (manual_login = login direto, sem cofre). */
  gateKind?: string | null;
  /** Plataforma do gate (ex.: kiwify) para nomear a espera. */
  gatePlatform?: string | null;
  /** Status do run vigente (queued/running/waiting_user/takeover/…). */
  runStatus?: string | null;
  hasMission?: boolean;
};

export function deriveComputerPresence(input: PresenceInput): ComputerPresence {
  const now = input.now ?? Date.now();
  const frameRecent = Boolean(input.frameAt && now - input.frameAt < 8000);
  const phase = computerSessionPhase({ status: input.status, sessionId: input.sessionId });
  const runStatus = (input.runStatus ?? "").toLowerCase();
  const waitingLogin =
    Boolean(input.waitingLogin) || Boolean(input.gateKind) || runStatus === "waiting_user";
  const runExecuting = runStatus === "running" || runStatus === "queued";
  const executing = Boolean(input.executing) || runExecuting;
  const live =
    frameRecent ||
    phase.phase === "ao-vivo" ||
    phase.phase === "reconectando" ||
    phase.phase === "inicializando" ||
    executing ||
    waitingLogin;
  const humanInControl = live && input.controller === "human";
  const agentInControl = live && !humanInControl && input.controller !== "unknown";

  const computerLabel = frameRecent && phase.phase !== "ao-vivo"
    ? "reconectando"
    : phase.phase === "ao-vivo"
      ? "conectado"
      : phase.phase === "reconectando"
        ? "reconectando"
        : phase.phase === "inicializando"
          ? "abrindo"
          : executing || waitingLogin
            ? "reconectando"
            : phase.phase === "erro"
              ? "falha"
              : "desligado";
  const controllerLabel = humanInControl
    ? "você no controle"
    : input.controller === "unknown" && live
      ? "confirmando o controle…"
      : agentInControl
        ? "agente no controle"
        : "sem controle ativo";

  let label: string;
  let tone: PresenceTone;
  if (waitingLogin) {
    label =
      input.gateKind === "manual_login"
        ? "esperando seu login manual"
        : "esperando seu login";
    tone = "waiting";
  } else if (humanInControl) {
    label = "você no controle";
    tone = "human";
  } else if (executing) {
    label = "trabalhando no navegador";
    tone = "working";
  } else if (phase.phase === "inicializando") {
    label = "abrindo o navegador…";
    tone = "live";
  } else if (phase.phase === "reconectando" || (frameRecent && phase.phase !== "ao-vivo")) {
    label = "reconectando o navegador…";
    tone = "live";
  } else if (phase.phase === "ao-vivo") {
    label = "no navegador";
    tone = "live";
  } else if (phase.phase === "erro") {
    label = "computador com falha — pode ligar de novo";
    tone = "error";
  } else {
    label = "pronto para trabalhar";
    tone = "idle";
  }

  return {
    live,
    label,
    tone,
    agentInControl,
    humanInControl,
    waitingLogin,
    computerLabel,
    controllerLabel,
    missionLabel: input.hasMission
      ? null
      : executing || waitingLogin || live
        ? "Tarefa desta conversa"
        : null,
  };
}
