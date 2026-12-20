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
 * Presença derivada ÚNICA (bateria 3): avatar, sala, Execução e faixa liam
 * polls diferentes e se contradiziam ("pronto para trabalhar" + "Agente no
 * controle" + "Nenhuma missão" + DESLIGADO com quadro vivo). Precedência:
 * quadro recente vence poll offline; executando vence "pronto"; "no
 * controle" só com sessão viva; missão ausente com tarefa da conversa não
 * vira "nenhuma missão".
 */
export type ComputerPresence = {
  live: boolean;
  label: string;
  agentInControl: boolean;
  missionLabel: string | null;
};

export function deriveComputerPresence(input: {
  status: string | null | undefined;
  sessionId?: string | null;
  controller?: string | null;
  frameAt?: number | null;
  now?: number;
  executing?: boolean;
  waitingLogin?: boolean;
  hasMission?: boolean;
}): ComputerPresence {
  const now = input.now ?? Date.now();
  const frameRecent = Boolean(input.frameAt && now - input.frameAt < 8000);
  const phase = computerSessionPhase({ status: input.status, sessionId: input.sessionId });
  const live = frameRecent || phase.phase === "ao-vivo" || phase.phase === "reconectando" || phase.phase === "inicializando";
  const agentInControl = live && input.controller !== "human";
  const label = input.waitingLogin
    ? "esperando seu login"
    : input.executing
      ? "trabalhando no navegador"
      : live
        ? frameRecent && phase.phase === "desligado"
          ? "ao vivo — reconectando a leitura"
          : agentInControl
            ? "no navegador"
            : "você no controle"
        : "pronto para trabalhar";
  return {
    live,
    label,
    agentInControl,
    missionLabel: input.hasMission
      ? null
      : input.executing || live
        ? "Tarefa desta conversa"
        : null,
  };
}
