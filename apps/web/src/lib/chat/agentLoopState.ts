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
  // Evidência visível exigida: palavra solta "captcha" no texto da
  // página (rodapé/script/home Shopee 2026-12-28) NÃO é desafio.
  if (/não (sou|é) um robô|nao (sou|e) um robo|i'?m not a robot|are you human|confirme que voc[eê] [eé] humano|complete (o|a) (captcha|verifica)|resolva (o|a) (captcha|verifica)|digite os caracteres|selecione (todas|as imagens)|verifica[cç][aã]o de seguran[cç]a (necess[aá]ria|obrigat[oó]ria)|security check (required|needed)|\/captcha\//.test(hay)) {
    return "captcha/verificação humana na página";
  }
  if (/(digite|insira|informe|enter|type).{0,40}(c[óo]digo de verifica[cç][aã]o|verification code|one[- ]time code)|autentica[cç][aã]o em duas etapas|c[óo]digo enviado (para|por|via)/.test(hay)) {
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
  // Motivo tipado da reserva (fluxo completo 2026-12-28): limite/cota/
  // provedor/persistência são bloqueio nomeado imediato — nunca
  // "tente uma alternativa" nem resposta vazia mascarando a causa.
  if (/session_limit|quota_exhausted|provider_unconfigured|persistence_unavailable|reservation_cancelled|bot_archived/.test(hay)) {
    return {
      action: "blocked",
      reason:
        input.message?.trim() ||
        "não consegui abrir o computador agora (sessão ocupada, cota ou provedor) — o objetivo ficou salvo para retomar",
    };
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
  /**
   * Gate de login realmente aberto (card na conversa). Sem ele,
   * objetivo que exige conta parado na tela/entrada de login NÃO
   * conclui — nem com JSON cru ecoado pelo modelo (bateria #349).
   */
  gateOpened?: boolean;
};

export type ObjectiveEvaluation = {
  state: AgentLoopState;
  decision: "complete" | "continue" | "blocked" | "waiting_login";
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

/** Objetivo que exige conta/login (não só abrir a página pública). */
export function objectiveRequiresAccount(objective: string): boolean {
  return /\b(login|entrar|entre|acessar|acesse|conta|produtos?|checkout|pedidos?|vendas?|afiliados?|compras?|an[úu]ncios?|publicar|vender)\b/i.test(
    objective
  );
}

/**
 * Texto final é dump JSON interno (snapshot/tool ecoado), não resposta:
 * objeto/array com chaves de tela/tool, status interno solto ou JSON
 * truncado com chave interna. JSON pedido explicitamente pelo usuário
 * não é dump — quem chama decide pelo objetivo.
 */
export function looksLikeRawJsonDump(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/\b(?:ACTION_OK|WAITING_HUMAN_(?:LOGIN|CHALLENGE|CONFIRMATION)|WAITING_LOGIN|MANUAL_LOGIN|GATE_PENDING)\b/.test(trimmed)) {
    return true;
  }
  const internalKey =
    /"(?:status|pageUrl|pageTitle|snapshot|snapshotText|elements|href|screenshot|title|text|name|value|label|role|index|inputType|placeholder|tool|capability|gateId|runId|epoch|modelId)"\s*:/;
  if (!internalKey.test(trimmed)) return false;
  // Dump começa como JSON (ou cerca de código JSON) — prosa que só
  // menciona uma chave entre aspas não é dump.
  return /^(?:```(?:json)?\s*)?[{[]/.test(trimmed) || /\{[^}]*"(?:elements|href|screenshot|snapshot|pageUrl|status)"\s*:/.test(trimmed);
}

/** Tela observada ainda é entrada/formulário de login (não logado). */
export function stillOnLoginSurface(evidence: LoopEvidence): boolean {
  const url = evidence.pageUrl ?? "";
  try {
    const path = new URL(url).pathname.toLowerCase();
    if (/\/(?:login|signin|sign-in|auth|entrar|acesso|acessar)(?:\/|$)/.test(path)) return true;
  } catch {
    if (/\/(?:login|signin|auth)\b/i.test(url)) return true;
  }
  if (/\b(?:login|entrar|acesse sua conta)\b/i.test(evidence.pageTitle ?? "")) return true;
  const snapshot = evidence.snapshotText ?? "";
  if (/campo de senha/i.test(snapshot)) return true;
  const labels = [...snapshot.matchAll(/\[\d+\]\s+\w+\s+"([^"]{1,80})"/g)].map((m) =>
    m[1].trim().toLowerCase()
  );
  return labels.some((label) =>
    /^(?:entrar|entre|acessar|acesse|login|log in|sign in|fa[çc]a login|fazer login|j[áa] tenho conta|minha conta|(?:entrar|entre|acessar|acesse)(?: na| em| a)? (?:sua |minha )?conta)$/.test(
      label
    )
  );
}

/** Intersticial dispensável (idioma/cookies): continuar, nunca gate. */
export function isDismissibleInterstitial(evidence: LoopEvidence): boolean {
  const snap = (evidence.snapshotText ?? "").toLowerCase();
  return /portugu[eê]s \(br\)/.test(snap) && /english/.test(snap);
}
/** Formulário real de login (senha/código/URL), não só botão Entre na home. */
export function isRealLoginForm(evidence: LoopEvidence): boolean {
  const url = evidence.pageUrl ?? "";
  try { if (/\/(?:login|signin|sign-in|auth|entrar)(?:\/|$)/.test(new URL(url).pathname.toLowerCase())) return true; } catch {}
  return /campo de senha|campo de c[óo]digo/i.test(evidence.snapshotText ?? "");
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
  /** Último erro nomeado de ferramenta: o desfecho nomeia ele, nunca só o sintoma. */
  lastToolFailure?: string | null;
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
    // Vazio do modelo não mascara erro de ferramenta já nomeado: a
    // causa final é o erro real (ex.: computador ocupado), não o vazio.
    return continueOrBlock(
      input.lastToolFailure?.trim()
        ? `${input.lastToolFailure.trim()}`
        : "resposta vazia sem executar o objetivo."
    );
  }
  if (announcesFutureStep(input.finalText)) {
    return continueOrBlock("anunciou o próximo passo em vez de executar.");
  }
  // JSON cru ecoado (snapshot/tool) nunca é conclusão — salvo JSON
  // pedido explicitamente no objetivo.
  if (!/\bjson\b/i.test(input.objective) && looksLikeRawJsonDump(input.finalText)) {
    return continueOrBlock(
      "devolveu JSON interno da tela/ferramenta em vez de executar e responder com o resultado observado."
    );
  }
  // Login sem gate: objetivo exige conta e a tela ainda mostra a
  // entrada/formulário de login. Sem card aberto, concluir aqui é
  // fingir login que não aconteceu — continuar até clicar na
  // entrada e a ferramenta parar no gate (manual no ML, seguro nas
  // demais). Com gate aberto, a espera é nomeada, não conclusão.
  if (objectiveRequiresAccount(input.objective) && isDismissibleInterstitial(ev)) {
    return continueOrBlock("tela com seletor de idioma/cookies ainda aberta — dispensar (Português (BR)/aceitar) e clicar em Entre até o formulário real de login; nenhum card/captcha sem evidência visível.");
  }
  if (objectiveRequiresAccount(input.objective) && stillOnLoginSurface(ev)) {
    if (ev.gateOpened) {
      return {
        state: "esperando_login",
        decision: "waiting_login",
        criterion,
        reason: "tela de login com espera aberta na conversa — aguardando você entrar para continuar.",
      };
    }
    return continueOrBlock(
      "objetivo exige conta, a tela ainda mostra a entrada de login e nenhum card de login foi aberto — clicar na entrada de login até a espera abrir."
    );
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
    "Se houver seletor de idioma/cookies, dispense primeiro (Português (BR), aceitar). Captcha/card só com evidência visível de desafio/formulário real — palavra solta na página não para o fluxo. Se a tela tiver botão/link de login (\"Entrar\", \"Entre\", \"Acesse\", \"Acesse sua conta\" ou link cujo destino é a tela de login) e o objetivo exigir conta, clique nele; se cair numa tela de login, a ferramenta para no card de login (manual onde a plataforma proíbe automatizar). " +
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
