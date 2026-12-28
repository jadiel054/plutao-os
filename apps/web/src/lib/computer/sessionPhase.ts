/**
 * Estado ÚNICO e honesto da sessão do computador para a tela.
 *
 * O servidor devolve status crus (creating/ready/reconnecting/closed/
 * expired/error/offline). A tela nunca mistura fontes: badge, texto do
 * corpo e botões derivam TODOS desta fase — nada de "sem sessão ativa"
 * no selo, "ocioso" no corpo e "inicializando" no aviso ao mesmo tempo
 * (achado do reteste profundo de 2026-12-15).
 */
import { loginPlatformLocative } from "@/lib/chat/humanizeActivity";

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
  if (/tool choice is none|called a tool|falha na chamada ao modelo|modelo não respondeu/i.test(text)) {
    return "Não consegui concluir este passo agora — segui com a página que já tinha aberto.";
  }
  if (/servidor não confirmou|não foi confirmado pelo servidor/i.test(text)) {
    return "Não consegui confirmar agora, então nada foi dado como feito. Tente de novo em instantes.";
  }
  if (/allowlist/i.test(text)) {
    return "Esse comando não está entre os permitidos no terminal do bot.";
  }
  if (/\bcofre\b/i.test(text)) {
    return text
      .replace(/guardad[oa] no cofre/gi, "guardado com segurança")
      .replace(/salvar no cofre/gi, "salvar com segurança")
      .replace(/cofre do bot/gi, "contas guardadas do bot")
      .replace(/\bcofre\b/gi, "conta guardada");
  }
  if (/\bcheckpoints?\b/i.test(text)) {
    return text.replace(/\bcheckpoints?\b/gi, "ponto de retomada");
  }
  if (/timeout|timed out|tempo esgotado|network error|failed to fetch/i.test(text)) {
    return "A página demorou demais para responder e nada foi concluído. Tente de novo — se repetir, o site pode estar lento ou bloqueando o acesso.";
  }
  if (/PERSISTENCE_UNAVAILABLE|persistência|durável indisponível/i.test(text)) {
    return "Não consegui confirmar o estado do computador agora, então nada foi executado. Tente de novo em instantes.";
  }
  if (/SESSION_LIMIT/i.test(text)) {
    return "O computador está aberto em outra conversa — encerre a anterior para ligar aqui.";
  }
  if (/QUOTA_EXHAUSTED/i.test(text)) {
    return "A cota gratuita do navegador acabou neste mês — novas sessões estão bloqueadas e nenhuma cobrança será feita.";
  }
  if (/PROVIDER_UNCONFIGURED/i.test(text)) {
    return "O navegador hospedado não está configurado no servidor agora.";
  }
  if (/RESERVATION_CANCELLED/i.test(text)) {
    return "A reserva do computador foi encerrada durante a inicialização — tente de novo.";
  }
  if (/BOT_ARCHIVED/i.test(text)) {
    return "Este bot está arquivado: o computador permanece desligado até a restauração.";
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
  /** Execução efetiva (run/turno) — contadores contam isto, não o status cru. */
  executing: boolean;
  /** Gate cancelado/expirado sem passo novo: run "running" fantasma. */
  cancelledWait: boolean;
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
  /**
   * false = primeira leitura (sessão/gate) ainda não voltou. Sem isto
   * a projeção afirmava "pronto para trabalhar"/"desligado" com o card
   * de login já esperando (transitório da bateria E).
   */
  loaded?: boolean;
  /** Gate pendente EXPLÍCITO (DTO lido); false = lido e não há gate. */
  gatePending?: boolean;
  waitingLogin?: boolean;
  /** Kind do gate pendente (manual_login = login direto, sem cofre). */
  gateKind?: string | null;
  /** Plataforma do gate (ex.: kiwify) para nomear a espera. */
  gatePlatform?: string | null;
  /** Status do run vigente (queued/running/waiting_user/takeover/…). */
  runStatus?: string | null;
  hasMission?: boolean;
  /** Último fechamento de gate do run (DTO/status) — pós-cancelamento. */
  lastGateClosed?: { outcome: string; at: string | number } | null;
  /**
   * Houve passo novo depois do fechamento? false explícito (status leu
   * os eventos) prova o fantasma em qualquer idade; undefined usa a
   * janela recente para não esconder trabalho que o chamador não viu.
   */
  hasStepAfterGateClose?: boolean;
};

/** Janela em que cancelamento sem passo conhecido ainda é fantasma. */
export const CANCELLED_WAIT_WINDOW_MS = 15 * 60 * 1000;

/**
 * Nome cruzando superfície: run achado pelo fallback do bot
 * (source="bot") cuja conversa é OUTRA que a da sala/monitor é
 * tarefa pedida no chat principal — a sala nomeia a origem em vez
 * de fingir que a tarefa nasceu nela. Card de login não muda.
 */
export function runOriginLabel(input: {
  source?: string | null;
  runConversationId?: string | null;
  currentConversationId?: string | null;
}): "tarefa do chat principal" | null {
  if (input.source !== "bot") return null;
  if (!input.runConversationId || !input.currentConversationId) return null;
  return input.runConversationId !== input.currentConversationId
    ? "tarefa do chat principal"
    : null;
}

/** Objetivo da presença com origem nomeada quando cruza superfície. */
export function presenceObjectiveLabel(
  objective: string | null | undefined,
  originLabel: string | null | undefined
): string | null {
  const clean = objective?.trim() ? objective.trim() : null;
  if (clean && originLabel) return `${originLabel}: ${clean}`;
  return clean ?? originLabel ?? null;
}

const PLATFORM_LABELS: Record<string, string> = {
  kiwify: "Kiwify",
  hotmart: "Hotmart",
  mercadolivre: "Mercado Livre",
  "mercado-livre": "Mercado Livre",
  mercadopago: "Mercado Pago",
  shopee: "Shopee",
  tiktok: "TikTok Shop",
  "tiktok-shop": "TikTok Shop",
  tiktokshop: "TikTok Shop",
  cakto: "Cakto",
  eduzz: "Eduzz",
  monetizze: "Monetizze",
  braip: "Braip",
  perfectpay: "Perfect Pay",
  greenn: "Greenn",
  hubla: "Hubla",
  lastlink: "Lastlink",
  kirvano: "Kirvano",
  amazon: "Amazon",
  aliexpress: "AliExpress",
  shein: "Shein",
  magalu: "Magalu",
  magazineluiza: "Magazine Luiza",
  americanas: "Americanas",
  casasbahia: "Casas Bahia",
  google: "Google",
  microsoft: "Microsoft",
  apple: "Apple",
  meta: "Meta",
  facebook: "Facebook",
  instagram: "Instagram",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  youtube: "YouTube",
  github: "GitHub",
  gitlab: "GitLab",
  vercel: "Vercel",
  netlify: "Netlify",
  supabase: "Supabase",
  neon: "Neon",
  shopify: "Shopify",
  stripe: "Stripe",
  paypal: "PayPal",
  nubank: "Nubank",
  notion: "Notion",
  canva: "Canva",
};

/** Subdomínios genéricos: nunca são o nome da plataforma. */
const GENERIC_HOST_LABELS = new Set([
  "www", "dashboard", "app", "login", "auth", "accounts", "account",
  "conta", "painel", "portal", "admin", "secure", "my", "central",
  "seller", "vendedor", "checkout", "pay", "api", "web", "m", "mobile",
  "home", "inicio", "entrar", "acesso", "sso", "oauth",
]);

const TLD_LABELS = new Set([
  "com", "br", "net", "org", "io", "app", "dev", "co", "me", "ai",
  "gov", "edu", "info", "site", "online", "store", "shop",
]);

/**
 * Plataforma do gate em nome humano (nunca host/domínio interno cru).
 *
 * O gate guarda o HOSTNAME inteiro (platformOfUrl): a espera na
 * Kiwify chegava como "dashboard.kiwify.com.br" e o primeiro rótulo
 * virava "Dashboard" na tela (bateria E). A plataforma é o rótulo
 * conhecido do host; sem conhecido, o rótulo registrável (antes do
 * TLD), pulando subdomínios genéricos. Só genérico = sem nome.
 */
export function gatePlatformLabel(raw: string | null | undefined): string | null {
  let host = (raw ?? "").trim().toLowerCase();
  if (!host) return null;
  host = host.replace(/^https?:\/\//, "").split(/[/?#]/)[0] ?? "";
  host = host.split("@").pop() ?? host;
  host = host.split(":")[0] ?? host;
  if (!host || host === "internal" || host.endsWith(".internal")) return null;
  const labels = host.split(".").filter(Boolean);
  if (labels.length === 1) {
    const only = labels[0]!;
    if (GENERIC_HOST_LABELS.has(only) || only === "plutao") return null;
    return PLATFORM_LABELS[only] ?? (only.charAt(0).toUpperCase() + only.slice(1));
  }
  for (const label of labels) {
    if (PLATFORM_LABELS[label]) return PLATFORM_LABELS[label];
  }
  const meaningful = labels.filter(
    (label) => !GENERIC_HOST_LABELS.has(label) && !TLD_LABELS.has(label)
  );
  const registrable = meaningful[meaningful.length - 1];
  if (!registrable || registrable === "plutao") return null;
  return registrable.charAt(0).toUpperCase() + registrable.slice(1);
}

export function deriveComputerPresence(input: PresenceInput): ComputerPresence {
  const now = input.now ?? Date.now();
  const frameRecent = Boolean(input.frameAt && now - input.frameAt < 8000);
  const phase = computerSessionPhase({ status: input.status, sessionId: input.sessionId });
  const runStatus = (input.runStatus ?? "").toLowerCase();
  const closedOutcomeEarly = (input.lastGateClosed?.outcome ?? "").toLowerCase();
  const gateClosedWithoutNewGate =
    (closedOutcomeEarly === "cancelled" ||
      closedOutcomeEarly === "canceled" ||
      closedOutcomeEarly === "expired") &&
    input.gatePending !== true &&
    !input.gateKind &&
    (input.waitingLogin !== true || input.gatePending === false);
  // Pós-cancelamento: runStatus "waiting_user" velho (poll de outra
  // fonte) NÃO ressuscita a espera que o fechamento já encerrou —
  // cabeçalho/selo/faixa seguiam "esperando" com o card cancelado.
  const waitingLogin =
    !gateClosedWithoutNewGate &&
    (Boolean(input.waitingLogin) ||
      Boolean(input.gateKind) ||
      input.gatePending === true ||
      runStatus === "waiting_user");
  // Pós-cancelamento (bateria D): o run volta "running" sem executar
  // passo nenhum — presença "trabalhando" era falsa. Gate cancelado/
  // expirado sem passo novo = espera encerrada, pronto para trabalhar.
  // Turno local executando de verdade (input.executing) vence: é passo.
  const closedOutcome = (input.lastGateClosed?.outcome ?? "").toLowerCase();
  const closedAt =
    typeof input.lastGateClosed?.at === "number"
      ? input.lastGateClosed.at
      : input.lastGateClosed?.at
        ? Date.parse(input.lastGateClosed.at)
        : NaN;
  const cancelledWait = Boolean(
    !waitingLogin &&
      !input.executing &&
      (runStatus === "running" || runStatus === "queued" || runStatus === "waiting_user") &&
      (closedOutcome === "cancelled" || closedOutcome === "canceled" || closedOutcome === "expired") &&
      (input.hasStepAfterGateClose === false ||
        (input.hasStepAfterGateClose === undefined &&
          Number.isFinite(closedAt) &&
          now - closedAt >= 0 &&
          now - closedAt <= CANCELLED_WAIT_WINDOW_MS))
  );
  const runExecuting = !cancelledWait && (runStatus === "running" || runStatus === "queued");
  const executing = Boolean(input.executing) || runExecuting;
  const live =
    frameRecent ||
    phase.phase === "ao-vivo" ||
    phase.phase === "reconectando" ||
    phase.phase === "inicializando" ||
    executing ||
    waitingLogin ||
    runStatus === "takeover";
  const humanInControl = live && (input.controller === "human" || runStatus === "takeover");
  const agentInControl = live && !humanInControl && input.controller !== "unknown";

  const unknown =
    input.loaded === false &&
    !waitingLogin &&
    !executing &&
    !cancelledWait &&
    phase.phase === "desligado";
  // Espera de login vence "desligado"/"falha" em TODAS as superfícies:
  // sessão fora do ar com gate/run esperando é espera, não desligado.
  // O rótulo nomeia a plataforma (Kiwify), nunca o subdomínio.
  const waitingPlatform = waitingLogin ? gatePlatformLabel(input.gatePlatform) : null;
  const computerLabel = unknown
    ? "verificando"
    : waitingLogin && phase.phase !== "ao-vivo" && phase.phase !== "inicializando"
    ? waitingPlatform
      ? `esperando seu login ${loginPlatformLocative(waitingPlatform)}`
      : "esperando seu login"
    : frameRecent && phase.phase !== "ao-vivo"
      ? "reconectando"
      : phase.phase === "ao-vivo"
        ? "conectado"
        : phase.phase === "reconectando"
          ? "reconectando"
          : phase.phase === "inicializando"
            ? "abrindo"
            : executing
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
  if (unknown) {
    label = "verificando o estado…";
    tone = "idle";
  } else if (waitingLogin) {
    const platform = waitingPlatform;
    label =
      input.gateKind === "manual_login"
        ? platform
          ? `esperando seu login manual ${loginPlatformLocative(platform)}`
          : "esperando seu login manual"
        : platform
          ? `esperando seu login ${loginPlatformLocative(platform)}`
          : "esperando seu login";
    tone = "waiting";
  } else if (cancelledWait && !humanInControl) {
    label = closedOutcome === "expired" ? "espera expirada" : "espera cancelada";
    tone = "idle";
  } else if (humanInControl) {
    label = "você no controle";
    tone = "human";
  } else if (executing) {
    label =
      runStatus === "queued" && !input.executing
        ? "na fila para trabalhar"
        : "trabalhando no navegador";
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
    executing,
    cancelledWait,
    label,
    tone,
    agentInControl,
    humanInControl,
    waitingLogin,
    computerLabel,
    controllerLabel,
    missionLabel: input.hasMission
      ? null
      : executing || waitingLogin
        ? "Tarefa desta conversa"
        : null,
  };
}
