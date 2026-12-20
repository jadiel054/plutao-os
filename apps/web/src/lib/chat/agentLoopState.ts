/**
 * LOOP DO AGENTE — máquina de estados garantida por código (puro, sem I/O).
 *
 * Causa da prova que falhou no aparelho (2026-12-19): o modelo anunciou
 * "próximo passo: ler a tela para localizar o login" e o turno encerrou —
 * texto sem ferramenta era conclusão. Aqui anunciar passo futuro NUNCA é
 * conclusão: com objetivo aberto o loop continua (empurrão explícito para
 * executar), para no gate certo (login/humano) ou declara bloqueio nomeado.
 *
 * Reforços aprovados: recuperação de erro com alternativa e limite
 * anti-loop-infinito; captcha/2FA vira "esperando humano"; DoD só fecha
 * com critério verificável observado (URL/título/snapshot/arquivo), nunca
 * com heurística de texto do modelo.
 */

export type AgentLoopState =
  | "executando"
  | "esperando_login"
  | "esperando_humano"
  | "retomando"
  | "concluido_evidencia"
  | "bloqueado_nomeado";

export const AGENT_LOOP_STATE_LABEL: Record<AgentLoopState, string> = {
  executando: "executando",
  esperando_login: "esperando seu login",
  esperando_humano: "esperando você no navegador",
  retomando: "retomando a tarefa",
  concluido_evidencia: "concluído com evidência",
  bloqueado_nomeado: "bloqueado",
};

const TRANSITIONS: Record<AgentLoopState, AgentLoopState[]> = {
  executando: ["executando", "esperando_login", "esperando_humano", "concluido_evidencia", "bloqueado_nomeado"],
  esperando_login: ["retomando", "esperando_humano", "bloqueado_nomeado"],
  esperando_humano: ["retomando", "bloqueado_nomeado"],
  retomando: ["executando", "esperando_login", "esperando_humano", "concluido_evidencia", "bloqueado_nomeado"],
  concluido_evidencia: [],
  bloqueado_nomeado: ["retomando"],
};

export function canTransitionLoop(from: AgentLoopState, to: AgentLoopState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Frase de intenção futura: anunciar o passo em vez de executá-lo. */
export function announcesFutureStep(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\bpr[óo]ximo passo\b/.test(t) ||
    /\bnext step\b/.test(t) ||
    /\b(agora\s+)?(vou|irei|pretendo|preciso)\s+(ler|abrir|clicar|procurar|localizar|verificar|navegar|entrar|acessar|buscar|continuar)\b/.test(t) ||
    /\b(vou|irei)\s+(fazer|executar|tentar)\b/.test(t) ||
    /\bdeixe-me\s+(ler|abrir|clicar|procurar|verificar)\b/.test(t)
  );
}

/** Captcha/2FA/verificação humana: nunca insistência cega — esperando humano. */
export function detectHumanChallenge(input: {
  text?: string | null;
  pageUrl?: string | null;
  pageTitle?: string | null;
}): string | null {
  const hay = `${input.pageTitle ?? ""} ${input.pageUrl ?? ""} ${input.text ?? ""}`.toLowerCase();
  if (/captcha|recaptcha|hcaptcha|não sou um robô|nao sou um robo|i'?m not a robot|verifica[cç][aã]o de seguran[cç]a|security check|are you human|confirme que voc[eê] [eé] humano/.test(hay)) {
    return "captcha/verificação humana na página";
  }
  if (/c[óo]digo de verifica[cç][aã]o|verification code|two[- ]factor|2fa|autentica[cç][aã]o em duas etapas|c[óo]digo enviado|one[- ]time code/.test(hay)) {
    return "código de verificação (2FA) pedido pela página";
  }
  return null;
}

export type RecoveryDecision = {
  action: "retry_alternative" | "waiting_human" | "blocked";
  reason: string;
};

/**
 * Recuperação de erro: seletor mudou/popup/timeout/aba nova → alternativa
 * sozinho; captcha/2FA/controle humano → esperando humano; erro repetido
 * além do limite → bloqueio nomeado (anti-loop-infinito).
 */
export function classifyRecovery(input: {
  error?: string | null;
  message?: string | null;
  snapshotText?: string | null;
  pageUrl?: string | null;
  pageTitle?: string | null;
  /** Quantas vezes ESTA mesma falha já se repetiu neste objetivo. */
  repeatCount?: number;
  maxRepeats?: number;
}): RecoveryDecision {
  const challenge = detectHumanChallenge({
    text: input.snapshotText,
    pageUrl: input.pageUrl,
    pageTitle: input.pageTitle,
  });
  if (challenge) return { action: "waiting_human", reason: challenge };

  const hay = `${input.error ?? ""} ${input.message ?? ""}`.toLowerCase();
  if (/human_in_control|controle humano|waiting_human|wainting_human_login|waiting_human_login/.test(hay)) {
    return { action: "waiting_human", reason: "controle humano ativo ou login aguardando você" };
  }
  if (/session_unavailable|session_not_found/.test(hay)) {
    return {
      action: "blocked",
      reason:
        "a sessão do navegador caiu e não consegui reconectar neste passo — ligue o computador de novo ou peça para continuar que eu reabro e retomo o objetivo",
    };
  }
  const maxRepeats = input.maxRepeats ?? 3;
  if ((input.repeatCount ?? 0) >= maxRepeats) {
    return {
      action: "blocked",
      reason: `a mesma falha se repetiu ${input.repeatCount} vezes — parei para não girar em loop; o objetivo ficou salvo para retomar`,
    };
  }
  if (/timeout|timed out|navigation|net::|target closed|session.*(closed|expired)|popup|nova aba|new tab|element.*(not found|não encontrado)|seletor|selector|not visible|intercept|invalid_input|action_failed/.test(hay)) {
    return {
      action: "retry_alternative",
      reason: "falha recuperável (página/elemento/timeout) — reler a tela e tentar outro caminho",
    };
  }
  return {
    action: "retry_alternative",
    reason: "falha no passo — reler a tela atual e tentar uma alternativa antes de desistir",
  };
}

/** Impressão digital da falha para contar repetição sem guardar texto cru. */
export function failureFingerprint(error: string | null | undefined, actionKind: string): string {
  return `${actionKind}:${(error ?? "erro").toUpperCase().slice(0, 60)}`;
}

export type LoopEvidence = {
  pageUrl?: string | null;
  pageTitle?: string | null;
  /** Snapshot numerado da tela observado pela ferramenta. */
  snapshotText?: string | null;
  files?: number;
  artifacts?: number;
  successfulSteps?: number;
};

export type ObjectiveEvaluation = {
  state: AgentLoopState;
  decision: "complete" | "continue" | "blocked";
  /** Critério verificável usado (URL/estado/artefato), em pt-BR. */
  criterion: string;
  reason: string;
};

/** Objetivo de vários passos exige mais que abrir a página inicial. */
export function isMultiStepObjective(objective: string): boolean {
  return /\b(login|entrar|acessar (a )?(conta|área|area)|produtos?|checkout|listar|resumir|encontrar|procurar|criar|publicar|gerar|comprar|vender|configurar|preencher|enviar|baixar|comparar|verificar (os|as|o|a)? ?(produtos|preços|precos|itens|pedidos|vendas))\b/i.test(
    objective
  );
}

/**
 * Avaliador de objetivo/DoD: texto final do modelo só conclui se houver
 * evidência observada compatível com o critério. Anúncio de próximo passo
 * ou objetivo aberto sem evidência → continuar executando; insistências
 * esgotadas → bloqueio nomeado, nunca sucesso fingido.
 */
export function evaluateBrowserObjective(input: {
  objective: string;
  finalText: string;
  evidence: LoopEvidence;
  /** Empurrões já dados neste objetivo. */
  nudges?: number;
  maxNudges?: number;
}): ObjectiveEvaluation {
  const maxNudges = input.maxNudges ?? 3;
  const nudges = input.nudges ?? 0;
  const ev = input.evidence;
  const hasPageEvidence = Boolean(ev.pageUrl || ev.pageTitle);
  const hasSnapshot = Boolean(ev.snapshotText?.trim());
  const multiStep = isMultiStepObjective(input.objective);
  const criterion = multiStep
    ? "tela lida (snapshot numerado) além da página inicial, com resultado observado citado"
    : "página observada (URL/título reais) citada na resposta";

  const continueOrBlock = (reason: string): ObjectiveEvaluation =>
    nudges >= maxNudges
      ? {
          state: "bloqueado_nomeado",
          decision: "blocked",
          criterion,
          reason: `${reason} Tentei retomar ${maxNudges} vezes sem fechar o critério — parei nomeando o bloqueio em vez de fingir conclusão.`,
        }
      : { state: "executando", decision: "continue", criterion, reason };

  if (!input.finalText.trim()) {
    return continueOrBlock("resposta vazia sem executar o objetivo.");
  }
  if (announcesFutureStep(input.finalText)) {
    return continueOrBlock("anunciou o próximo passo em vez de executar.");
  }
  if (!hasPageEvidence && !(ev.files || ev.artifacts)) {
    return continueOrBlock("nenhuma evidência observada (URL/título/snapshot) sustenta a conclusão.");
  }
  if (multiStep && !hasSnapshot) {
    return continueOrBlock("objetivo de vários passos sem leitura de tela (snapshot) — abrir a página não conclui.");
  }
  if (multiStep && (ev.successfulSteps ?? 0) < 2) {
    return continueOrBlock("objetivo de vários passos com um único passo executado — continuar o fluxo.");
  }
  return {
    state: "concluido_evidencia",
    decision: "complete",
    criterion,
    reason: `critério verificado: ${criterion}${ev.pageUrl ? ` (${ev.pageUrl})` : ""}.`,
  };
}

/** Instrução de retomada injetada no loop (interna; nunca vai crua à tela). */
export function loopContinueInstruction(evaluation: ObjectiveEvaluation): string {
  return (
    `O objetivo continua aberto: ${evaluation.reason} ` +
    "Execute AGORA o próximo passo com a tool \"computer\" (JSON puro), usando os elementos numerados do snapshot mais recente. " +
    "Se a tela tiver botão/link de login e o objetivo exigir conta, clique nele; se cair numa tela de login, a ferramenta para no card seguro. " +
    "Não responda anunciando o que vai fazer — faça, ou declare o bloqueio concreto que encontrou."
  );
}

/**
 * Roteamento de modelo (reforço D): passo simples do loop (escolher o
 * próximo clique a partir do snapshot) usa o modelo barato da MESMA rota/
 * chave quando ele existe; planejamento e conclusão seguem no modelo
 * principal. Sem variante barata conhecida, mantém o principal — nunca
 * troca de provedor/chave por conta própria.
 */
export function chooseCheapStepModel<T extends { model: string; baseUrl: string }>(
  primary: T
): T {
  if (
    primary.baseUrl === "https://api.groq.com/openai/v1" &&
    primary.model === "openai/gpt-oss-120b"
  ) {
    return { ...primary, model: "openai/gpt-oss-20b" };
  }
  return primary;
}
