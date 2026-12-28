/**
 * TOOL "computer" — NIX OPERA O NAVEGADOR REMOTO (Parte 2 da auditoria).
 *
 * É a ferramenta que torna o fluxo funcional REAL: Nix recebe a tarefa,
 * localiza o sistema (GitHub/Vercel/contexto) e opera o site no Chromium
 * remoto como um usuário — navegação e clique/digitação por elemento
 * numerado (mouse/tecla por coordenada NÃO existem para o agente;
 * takeover humano usa rota própria) — sempre com:
 *  - controller DURÁVEL confirmado como "agent" ANTES de cada comando
 *    (não confirmado → nenhum comando CDP é enviado — fail-safe);
 *  - controle humano ATIVO → a recusa é imediata (pausa real do agente);
 *  - navegação pelo guard de URLs (SSRF: loopback/privadas/metadata);
 *  - CHECKPOINT durável atualizado a cada ação (objective/etapas/URL/
 *    estado do navegador) — a retomada não depende de nova mensagem;
 *  - TELA DE LOGIN: se detectada e SEM credencial autorizada no cofre do
 *    runtime, Nix pede intervenção humana (requestHumanIntervention) — o
 *    botão "Assumir controle" aparece na mensagem do Chat. Nix nunca pede
 *    senha no chat e nunca procura senhas em arquivos/logs/env/repositórios;
 *    após o login ele continua usando a SESSÃO autenticada (cookies vivem
 *    no navegador, não no agente).
 */
import { createHash } from "node:crypto";
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";
import {
  conversationStoppedAfter,
  ensureRunForStep,
  gateKindForIntervention,
  recordBlockedByGate,
  runFenceState,
  RunFencedError,
  RUN_STEER_MESSAGE,
  RUN_STOPPED_MESSAGE,
  type RunRecord,
} from "@/lib/runs/runRecorder";
import {
  appendRunEvent,
  getRunStore,
  type RunEventRecord,
} from "@/lib/runs/runStore";
import { RunTransitionError, StaleRunEpochError } from "@plutao/domain";
import {
  claimRunOwnership,
  getProcessWorkerId,
  startRunOwnershipHeartbeat,
} from "@/lib/runs/runOwner";
import { computerSessions } from "@/lib/computer/sessionManager";
import {
  ComputerProviderError,
  type ComputerActionResult,
  type ComputerBrowserAction,
  type ComputerSession,
} from "@/lib/computer/provider";
import type { ToolName, ToolResult } from "@/lib/runtime/tools/types";
import {
  getLatestCheckpoint,
  getPendingLoginIntervention,
  requestHumanIntervention,
  supersedePendingLoginIntervention,
  saveComputerCheckpoint,
  type ComputerCheckpoint,
} from "./computerFlow";
import { isHumanInControl } from "./buildRunner";
import { attemptAssistedLogin } from "./assistedLogin";
import { classifyDomLogin, isAutomatedLoginForbiddenHost } from "@/lib/computer/loginDetect";
import {
  interstitialClickEffective,
  interstitialNextClick,
  interstitialOverlayPresent,
  formatPageSnapshotDiff,
  isPasswordElement,
  matchPageElement,
  PAGE_TYPE_MAX_TEXT,
  type PageSnapshot,
} from "@/lib/computer/pageRead";
import { checkDestructiveAction, destructiveAuditLine } from "./destructiveAction";
import { detectHumanChallenge, objectiveRequiresAccount } from "./agentLoopState";
import { emitObservation } from "@/lib/events/appendConversationEvent";
import { isLoginScreen } from "@/lib/computer/urlGuard";
import { gatePlatformLabel } from "@/lib/computer/sessionPhase";
import { loginPlatformPhrase } from "./humanizeActivity";
import { and, eq } from "drizzle-orm";
import { agents, conversations } from "@plutao/db";
import { getDb } from "@/lib/db";
import { botAllowsComputer } from "@/lib/bots/constants";

/** Bot da conversa (cofre/mandato da F6); null no chat principal sem bot. */
async function resolveConversationBotId(userId: string, conversationId: string): Promise<string | null> {
  try {
    const rows = await getDb()
      .select({ botId: conversations.botId })
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
      .limit(1);
    return rows[0]?.botId ?? null;
  } catch { return null; }
}

/**
 * Allowlist do computador por bot (PR-6): desligar "Computador" no
 * editor do bot bloqueia o navegador dele de verdade. Legado sem o id
 * continua ligado (marcador computer:off é o desligamento explícito).
 * Erro de leitura = fail-closed nomeado, nenhuma ação.
 */
async function resolveBotAllowsComputer(
  userId: string,
  botId: string
): Promise<boolean> {
  const rows = await getDb()
    .select({ tools: agents.tools })
    .from(agents)
    .where(and(eq(agents.id, botId), eq(agents.userId, userId), eq(agents.kind, "bot")))
    .limit(1);
  if (!rows[0]) return false;
  return botAllowsComputer(rows[0].tools);
}

type AgentComputerInput = Partial<{
  objective: string;
  currentStep: string;
  nextAction: string;
  kind: string;
  type: string;
  url: string;
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
  button: string;
  text: string;
  index: number;
  label: string;
  submit: boolean;
  explicitNewRequest: boolean;
}>;

export type ParsedAgentComputerInput = {
  /**
   * "inspect" lê a página ATUAL (URL/título) sem navegar — é o que o
   * pedido do balão sem URL exige ("me diga o título desta página").
   * Sem ele o modelo tentava navigate sem URL/about:blank e caía em
   * INVALID_INPUT, pedindo a URL que já estava aberta na tela.
   */
  action:
    | ComputerBrowserAction
    | { kind: "inspect" }
    | { kind: "read" }
    | { kind: "click"; index?: number; label?: string }
    | { kind: "type"; index?: number; label?: string; text: string; submit?: boolean };
  objective?: string;
  currentStep?: string;
  nextAction?: string;
  /** Só o passo determinístico de pedido novo do usuário seta (nunca o modelo). */
  explicitNewRequest?: boolean;
};

/** Domínio registrável aproximado (kiwify.com.br, mercadolivre.com.br). */
export function registrableDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const parts = host.split(".").filter(Boolean);
    if (parts.length <= 2) return host;
    const secondLevel = new Set(["com", "net", "org", "gov", "edu", "co"]);
    if (parts[parts.length - 1].length === 2 && secondLevel.has(parts[parts.length - 2])) {
      return parts.slice(-3).join(".");
    }
    return parts.slice(-2).join(".");
  } catch {
    return null;
  }
}

export function parseAgentComputerInput(raw: string): ParsedAgentComputerInput | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const p = parsed as AgentComputerInput;
  if (typeof p.kind !== "string" || !p.kind) return null;
  const meta = {
    ...(p.explicitNewRequest === true ? { explicitNewRequest: true } : {}),
    objective: typeof p.objective === "string" && p.objective.trim() ? p.objective.trim() : undefined,
    currentStep: typeof p.currentStep === "string" && p.currentStep.trim() ? p.currentStep.trim() : undefined,
    nextAction: typeof p.nextAction === "string" && p.nextAction.trim() ? p.nextAction.trim() : undefined,
  };
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  if (p.kind === "inspect" || p.kind === "read") {
    return { action: { kind: p.kind }, ...meta };
  }
  if (p.kind === "click" || p.kind === "type") {
    const index = num(p.index);
    const label = typeof p.label === "string" && p.label.trim() ? p.label.trim().slice(0, 120) : undefined;
    if (index === null && !label) return null;
    const target = { ...(index !== null ? { index } : {}), ...(label ? { label } : {}) };
    if (p.kind === "click") return { action: { kind: "click", ...target }, ...meta };
    if (typeof p.text !== "string" || !p.text || p.text.length > PAGE_TYPE_MAX_TEXT) return null;
    return { action: { kind: "type", ...target, text: p.text, submit: p.submit === true }, ...meta };
  }
  if (p.kind === "navigate") {
    if (typeof p.url !== "string") return null;
    const url = assertPublicHttpUrl(p.url);
    if (!url.ok) return null;
    return { action: { kind: "navigate", url: url.url }, ...meta };
  }
  if (p.kind === "scroll") {
    const x = num(p.x); const y = num(p.y); const dx = num(p.deltaX); const dy = num(p.deltaY);
    if (x === null || y === null || dx === null || dy === null) return null;
    return { action: { kind: "scroll", x, y, deltaX: dx, deltaY: dy }, ...meta };
  }
  return null;
}

/**
 * PASSO IDEMPOTENTE (PR-2 F9): stepId determinístico, não randomUUID.
 *
 * O loop (buildRunner/dispatcher) NÃO passa contador de passo hoje —
 * conferido: dispatchChatBuildTool e o dispatcher chamam sem seq. Por
 * isso a identidade do passo é derivada do estado durável:
 *
 *   stepId = hash(runId + epoch + tool + args normalizados + occurrence)
 *
 * - `occurrence` automática = nº de tool_finished JÁ registrados com
 *   os mesmos args neste run/época (sondagem por idempotencyKey
 *   `<stepId>:tool_finished`, occ 0,1,2…). Repetido legítimo em
 *   sequência (clicar "próximo" de novo, reler a tela) tem o finished
 *   anterior no log → occurrence sobe → stepId novo → executa.
 * - Duplicado concorrente/em voo (mesmos args, finished ainda não
 *   existe) deriva o MESMO stepId → o claim tool_started por
 *   idempotencyKey perde a corrida → STEP_IN_FLIGHT, sem duplicar o
 *   clique. Base lastSeq sozinha não servia: duplicado que chega
 *   depois do tool_started leria lastSeq novo e executaria de novo.
 * - `stepSeq` explícito do chamador (contador do loop, quando ele
 *   passar a mandar) substitui a occurrence: retry com o mesmo
 *   stepSeq depois do finished devolve o resultado registrado sem
 *   reexecutar; stepSeq novo é passo novo mesmo com args idênticos.
 * - Limite honesto: sem stepSeq, retry sequencial DEPOIS do finished
 *   é indistinguível de repetido legítimo e executa (occurrence nova).
 *   Quem precisa de exactly-once pós-conclusão manda stepSeq.
 *
 * Args = só a AÇÃO (objective/currentStep/nextAction são metadado do
 * modelo e não mudam o efeito físico; incluí-los deixaria o modelo
 * duplicar o clique reformulando o objetivo). Texto digitado entra só
 * no hash — nunca gravado no payload do log.
 */
export function normalizeComputerActionArgs(
  action: ParsedAgentComputerInput["action"]
): Record<string, unknown> {
  const label =
    "label" in action && action.label
      ? action.label.trim().toLowerCase().replace(/\s+/g, " ")
      : undefined;
  switch (action.kind) {
    case "navigate":
      return { kind: action.kind, url: action.url.trim() };
    case "click":
      return {
        kind: action.kind,
        ...(action.index !== undefined ? { index: action.index } : {}),
        ...(label ? { label } : {}),
      };
    case "type":
      return {
        kind: action.kind,
        ...(action.index !== undefined ? { index: action.index } : {}),
        ...(label ? { label } : {}),
        text: action.text,
        submit: action.submit === true,
      };
    case "scroll":
      return {
        kind: action.kind,
        x: action.x,
        y: action.y,
        deltaX: action.deltaX,
        deltaY: action.deltaY,
      };
    default:
      return { kind: action.kind };
  }
}

function stableStringify(value: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
  );
}

export function computerStepArgsHash(
  action: ParsedAgentComputerInput["action"]
): string {
  return createHash("sha256")
    .update(stableStringify(normalizeComputerActionArgs(action)))
    .digest("hex")
    .slice(0, 32);
}

export function deterministicComputerStepId(input: {
  runId: string;
  epoch: number;
  tool: string;
  action: ParsedAgentComputerInput["action"];
  /** "occ:<n>" automática ou "seq:<n>" explícita do chamador. */
  occurrence: string;
}): string {
  const digest = createHash("sha256")
    .update(
      [
        input.runId,
        String(input.epoch),
        input.tool,
        computerStepArgsHash(input.action),
        input.occurrence,
      ].join("\0")
    )
    .digest("hex")
    .slice(0, 32);
  return `step_${digest}`;
}

/**
 * Resultado já registrado de um passo duplicado (tool_finished com a
 * mesma chave): devolve o payload gravado sem reexecutar a ação. O
 * output completo não é gravado no log (página pode ser grande/
 * sensível; payload trunca em 500) — se um dia estiver no payload,
 * ele volta; senão o resultado é remontado de status/pageUrl/título.
 */
function recordedStepResult(tool: ToolName, finished: RunEventRecord): ToolResult {
  const payload = finished.payload ?? {};
  if (payload.ok === false) {
    return toolFailure(
      tool,
      typeof payload.error === "string" && payload.error ? payload.error : "ACTION_FAILED",
      "Este passo já foi executado e falhou com esse resultado registrado — não repeti a ação. Para tentar de novo de propósito, avance o passo (novo stepSeq/ocorrência)."
    );
  }
  const recordedOutput =
    typeof payload.output === "string" && payload.output
      ? payload.output
      : typeof payload.result === "string" && payload.result
        ? payload.result
        : null;
  if (recordedOutput) {
    try {
      const parsed = JSON.parse(recordedOutput) as Record<string, unknown>;
      return {
        ok: true,
        tool,
        input: "",
        output: JSON.stringify({ ...parsed, duplicate: true }),
        durationMs: 0,
      };
    } catch {
      return { ok: true, tool, input: "", output: recordedOutput, durationMs: 0 };
    }
  }
  return {
    ok: true,
    tool,
    input: "",
    output: JSON.stringify({
      status: typeof payload.status === "string" && payload.status ? payload.status : "ACTION_OK",
      pageUrl: typeof payload.pageUrl === "string" ? payload.pageUrl : null,
      pageTitle: typeof payload.pageTitle === "string" ? payload.pageTitle : null,
      duplicate: true,
      detail:
        "passo idêntico já executado neste run — devolvi o resultado registrado sem repetir a ação no navegador.",
    }),
    durationMs: 0,
  };
}

const lastSnapshotBySession = new Map<string, PageSnapshot>();
const SNAPSHOT_CACHE_MAX = 50;

function rememberSnapshot(key: string, snapshot: PageSnapshot): PageSnapshot | null {
  const previous = lastSnapshotBySession.get(key) ?? null;
  lastSnapshotBySession.set(key, snapshot);
  if (lastSnapshotBySession.size > SNAPSHOT_CACHE_MAX) {
    const oldest = lastSnapshotBySession.keys().next().value;
    if (oldest) lastSnapshotBySession.delete(oldest);
  }
  return previous;
}

function toolFailure(tool: string, error: string, message: string): ToolResult {
  return { ok: false, tool, input: "", error, message, durationMs: 0 };
}

/**
 * Sessão caiu no meio da ação (Fatia E, caso Wikipedia): o provedor
 * responde SESSION_NOT_FOUND/SESSION_UNAVAILABLE. Detecção pelo código
 * tipado quando existe; pela mensagem quando o erro veio achatado
 * (clique/digitação devolvem só o texto do erro).
 */
export function isSessionLostError(err: unknown): boolean {
  if (err instanceof ComputerProviderError) {
    return err.reason === "SESSION_NOT_FOUND";
  }
  const record =
    err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  const code = record?.reason ?? record?.code;
  if (code === "SESSION_NOT_FOUND" || code === "SESSION_UNAVAILABLE") return true;
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /SESSION_NOT_FOUND|SESSION_UNAVAILABLE/.test(message);
}

/**
 * Só ação idempotente repete sozinha após reabrir a sessão:
 * navigate/inspect/read não têm efeito colateral no site. Click/type/
 * scroll podem ter executado antes da queda — repetir duplicaria o
 * efeito (enviar formulário duas vezes), então a sessão é reaberta
 * para o próximo passo e a ação falha nomeada, sem repetir.
 */
export function canRetryAfterSessionLoss(kind: string): boolean {
  return kind === "navigate" || kind === "inspect" || kind === "read";
}

/** Falha nomeada de sessão (mensagem pronta para a tela, sem código cru). */
class SessionLostNamedError extends Error {
  readonly code = "SESSION_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "SessionLostNamedError";
  }
}

/**
 * Sessão caiu/sem sessão com alvo conhecido de login: host proibido
 * (Mercado Livre, #338) ou intenção de login conhecida (URL de login
 * ou objetivo/etapa nomeando login/conta). Nesse caso a espera nasce
 * mesmo sem sessão — run+gate manual_login nomeado pela plataforma,
 * orientação manual, nada guardado nem automatizado. Sem alvo/login
 * conhecido, segue a falha nomeada de sessão (sem gate inventado).
 */
export function sessionLostLoginTarget(
  parsed: ParsedAgentComputerInput,
  checkpointPageUrl: string | null | undefined
): { targetUrl: string; forbiddenHost: boolean } | null {
  const targetUrl =
    parsed.action.kind === "navigate" ? parsed.action.url : checkpointPageUrl ?? null;
  if (!targetUrl) return null;
  const forbiddenHost = isAutomatedLoginForbiddenHost(targetUrl);
  const intentText = [parsed.objective, parsed.currentStep, parsed.nextAction]
    .filter(Boolean)
    .join(" ");
  const loginIntent =
    isLoginScreen(targetUrl, null) ||
    /\b(login|entrar|acessar|conta|produtos?|checkout|pedidos?|vendas?|afiliado)\b/i.test(
      intentText
    );
  return forbiddenHost || loginIntent ? { targetUrl, forbiddenHost } : null;
}

function mergeCheckpoint(
  previous: ComputerCheckpoint | null,
  input: ParsedAgentComputerInput,
  pageUrl: string | null,
  sessionId: string | null,
  sessionStatus: string | null
): ComputerCheckpoint {
  // Site novo sem objetivo próprio NÃO herda objetivo/etapas do site
  // anterior (bateria 3: objetivo do ML dentro do card da Kiwify).
  const previousDomain = registrableDomain(previous?.pageUrl);
  const nextDomain = registrableDomain(pageUrl);
  const siteChanged = Boolean(previousDomain && nextDomain && previousDomain !== nextDomain);
  const inherit = !siteChanged || Boolean(input.objective?.trim());
  return {
    objective: input.objective?.trim()
      ? input.objective.trim()
      : inherit
        ? previous?.objective || "tarefa no navegador remoto"
        : "tarefa no navegador remoto",
    currentStep: input.currentStep?.trim()
      ? input.currentStep.trim()
      : inherit
        ? previous?.currentStep || ""
        : "",
    completedActions: inherit ? previous?.completedActions ?? [] : [],
    nextAction: input.nextAction?.trim()
      ? input.nextAction.trim()
      : inherit
        ? previous?.nextAction || ""
        : "",
    pageUrl,
    browserSession: { sessionId, status: sessionStatus },
    humanIntervention: previous?.humanIntervention ?? { note: null, resolvedAt: null },
    updatedAt: Date.now(),
  };
}

/**
 * Executa UM passo do agente no navegador remoto. Retorna ToolResult —
 * o loop do build flow injeta no contexto do modelo.
 */
export async function runComputerAgentStep(opts: {
  userId: string;
  conversationId: string | null;
  input: string;
  tool?: ToolName;
  /** Bot dono do cofre (F6); ausente = bot da conversa. */
  botId?: string | null;
  /** Início do fluxo: stop/steer posteriores barram este passo tardio. */
  flowStartedAtMs?: number;
  /**
   * Contador de passo do loop, quando o chamador tiver um (F9): retry
   * com o mesmo stepSeq é o MESMO passo (resultado registrado, sem
   * reexecutar); stepSeq novo é passo novo. Ausente = occurrence
   * derivada dos tool_finished do run (ver deterministicComputerStepId).
   */
  stepSeq?: number;
  /**
   * Worker dono do lease (PR-2): ausente = worker deste processo
   * (pid+uuid). Loop/retomada do mesmo processo compartilham o dono;
   * outro processo com lease vigente barra o passo duplicado.
   */
  workerId?: string;
}): Promise<ToolResult> {
  const tool: ToolName = opts.tool ?? "computer";
  if (!opts.conversationId) {
    return toolFailure(tool, "NO_CONVERSATION", "O computador remoto opera dentro de uma conversa.");
  }

  // DONO DA SESSÃO (PR1 Sala do Bot): conversa de bot reserva/usa a sessão
  // DO BOT (computer_sessions.bot_id), nunca uma sessão genérica. Antes a
  // reserva saía sem botId: a sala/monitor do bot (durableViewForBot) não
  // enxergava o computador que o chat do bot tinha ligado, e o bot podia
  // disputar a política genérica em vez da dele. Bot explícito do chamador
  // vence; ausente, resolve pelo bot persistido na conversa. Chat principal
  // sem bot segue genérico (botId null — política intacta).
  const botId =
    opts.botId ?? (await resolveConversationBotId(opts.userId, opts.conversationId));
  if (botId) {
    let allowed: boolean;
    try {
      allowed = await resolveBotAllowsComputer(opts.userId, botId);
    } catch {
      return toolFailure(
        tool,
        "COMPUTER_ALLOWLIST_UNAVAILABLE",
        "Não consegui confirmar a permissão do computador deste bot — nenhuma ação executada; tente de novo."
      );
    }
    if (!allowed) {
      return toolFailure(
        tool,
        "COMPUTER_DISABLED_FOR_BOT",
        "O computador (navegador) está desligado nas ferramentas deste bot. Ligue em Bots → editor do bot → Ferramentas → Computador para ele operar sites; nada foi executado."
      );
    }
  }
  // Sessão viva DESTE bot pode estar vinculada a outra conversa dele (ex.:
  // ligada pela sala /escritorio/[id]): operar NELA, pela conversationId da
  // sessão — attach/ensure/reserva e o gate durável leem essa conversa.
  // Sem sessão viva, a conversa atual é a de trabalho e a reserva nasce nela
  // já com bot_id. Checkpoint/card de login continuam na conversa atual,
  // onde o usuário está falando.
  const botView = botId
    ? await computerSessions.durableViewForBot(opts.userId, botId).catch(() => null)
    : null;
  const sessionConversationId =
    botView?.sessionId && botView.conversationId
      ? botView.conversationId
      : opts.conversationId;

  // STOP anterior a este passo (inclusive lápide sem run): passo
  // tardio do fluxo parado não adquire sessão nem executa nada.
  if (opts.flowStartedAtMs !== undefined) {
    try {
      const stopped =
        (await conversationStoppedAfter(opts.conversationId, opts.flowStartedAtMs)) ||
        (sessionConversationId !== opts.conversationId &&
          (await conversationStoppedAfter(sessionConversationId, opts.flowStartedAtMs)));
      if (stopped) {
        return toolFailure(tool, "STOPPED_BY_USER", RUN_STOPPED_MESSAGE);
      }
    } catch {
      return toolFailure(
        tool,
        "RUN_STATE_UNAVAILABLE",
        "Não consegui confirmar se você pediu para parar — nenhuma ação executada; tente de novo."
      );
    }
  }

  // CONTROLE HUMANO ATIVO → o agente NÃO executa nada (pausa real). Vale
  // para a conversa atual E para a conversa da sessão do bot, se diferirem.
  if (
    (await isHumanInControl(opts.conversationId, opts.userId)) ||
    (sessionConversationId !== opts.conversationId &&
      (await isHumanInControl(sessionConversationId, opts.userId)))
  ) {
    return toolFailure(
      tool,
      "HUMAN_IN_CONTROL",
      "Usuário está no controle do navegador — aguardando devolução para continuar."
    );
  }

  // Humano durável barra ANTES de qualquer coisa (inclusive parse).
  // "unknown" aqui NÃO barra: em conversa nova ainda não existe registro
  // durável — era a causa do CONTROL_UNCONFIRMED no chat novo ("Abra
  // https://example.com…"): o gate rodava antes de reservar a sessão,
  // então a sessão nunca nascia e o título nunca vinha. A confirmação
  // durável definitiva roda DEPOIS de garantir a sessão (a reserva nasce
  // com controller "agent" no store) e ANTES de qualquer comando CDP.
  const durableBefore = await computerSessions
    .durableControllerState(sessionConversationId, opts.userId)
    .catch(() => "unknown" as const);
  if (durableBefore === "human") {
    return toolFailure(tool, "HUMAN_IN_CONTROL", "Controle humano ativo (durável) — agente pausado.");
  }

  // PARADA DURA NO SERVIDOR: intervenção de login pendente (card seguro
  // aguardando) → nenhum passo do agente executa ação, em nenhuma
  // superfície. Só resolve pelo card/login assistido ou devolução do
  // controle humano. Vale para a conversa atual e a da sessão do bot.
  const parsedEarly = parseAgentComputerInput(opts.input);
  // Fatia B: gate por identidade (conversa, fallback bot com dono
  // conferido). Erro de leitura de estado NÃO vira "sem espera":
  // bloqueio nomeado, nenhuma ação executada (falha fechada).
  let pendingLogin: Awaited<ReturnType<typeof getPendingLoginIntervention>>;
  try {
    pendingLogin =
      (await getPendingLoginIntervention(opts.conversationId, {
        botId,
        userId: opts.userId,
      })) ??
      (sessionConversationId !== opts.conversationId
        ? await getPendingLoginIntervention(sessionConversationId, {
            botId,
            userId: opts.userId,
          })
        : null);
  } catch {
    return toolFailure(
      tool,
      "RUN_STATE_UNAVAILABLE",
      "Não consegui ler o estado da espera de login — nenhuma ação executada; tente de novo."
    );
  }
  if (pendingLogin) {
    // Pedido NOVO explícito do usuário para outro site supersede a espera
    // antiga (sem apagar credencial/sessão/histórico). Passo do modelo ou
    // mesmo site continuam barrados — o modelo não descarta o card sozinho.
    const supersedes =
      parsedEarly?.explicitNewRequest === true &&
      parsedEarly.action.kind === "navigate" &&
      registrableDomain(parsedEarly.action.url) !== null &&
      registrableDomain(parsedEarly.action.url) !== registrableDomain(pendingLogin.pageUrl);
    if (supersedes && parsedEarly.action.kind === "navigate") {
      const next = {
        objective: parsedEarly.objective?.trim() || "tarefa no navegador remoto",
        pageUrl: parsedEarly.action.url,
      };
      try {
        // Por identidade: supersede o run DO GATE (pode viver em outra
        // conversa, via bot); a segunda chamada só emite o evento na
        // conversa da sessão e o supersede vira no-op (já terminal).
        await supersedePendingLoginIntervention(opts.conversationId, next, {
          runId: pendingLogin.runId,
        });
        if (sessionConversationId !== opts.conversationId) {
          await supersedePendingLoginIntervention(sessionConversationId, next, {
            runId: pendingLogin.runId,
          });
        }
      } catch {
        // Falha fechada (Fatia A): sem registrar o supersede, o gate
        // velho continua vigente — não navegar para o site novo.
        return toolFailure(
          tool,
          "RUN_STATE_UNAVAILABLE",
          "Não consegui registrar a substituição da espera de login anterior — nenhuma ação executada; tente de novo."
        );
      }
    } else {
      // Fatia A: bloqueio registrado no run/gate persistido (ponte do
      // legado: cria run+gate se ainda não existirem). Falha de
      // registro é nomeada, nunca silenciosa.
      try {
        await recordBlockedByGate({
          conversationId: opts.conversationId,
          userId: opts.userId,
          botId,
          objective:
            pendingLogin.objective?.trim() ||
            parsedEarly?.objective?.trim() ||
            "tarefa no navegador remoto",
          gateKind:
            pendingLogin.kind ??
            gateKindForIntervention({
              kind: "login",
              manualOnly: isAutomatedLoginForbiddenHost(pendingLogin.pageUrl),
            }),
          pageUrl: pendingLogin.pageUrl,
          // Gate já identificado: observação no run dele, sem criar
          // run novo nesta conversa.
          runId: pendingLogin.runId,
        });
      } catch {
        return toolFailure(
          tool,
          "RUN_STATE_UNAVAILABLE",
          "Login aguardando você, mas não consegui registrar o estado da espera — nenhuma ação executada; tente de novo."
        );
      }
      return {
        ok: true,
        tool,
        input: "",
        output: JSON.stringify({
          status: "WAITING_HUMAN_LOGIN",
          pageUrl: pendingLogin.pageUrl,
          detail:
            "Login aguardando você no card seguro/conversa — nenhuma ação executada. Após o login, eu retomo a tarefa daqui. Um pedido novo para outro site substitui esta espera.",
        }),
        durationMs: 0,
      } satisfies ToolResult;
    }
  }

  const parsed = parsedEarly;
  if (!parsed) {
    return toolFailure(
      tool,
      "INVALID_INPUT",
      "Use {\"kind\":\"navigate\"|\"read\"|\"click\"|\"type\"|\"inspect\"|\"scroll\", ...}. \"read\" lê a tela (texto + botões/campos numerados); \"click\"/\"type\" agem pelo index ou label da leitura — mouse/tecla por coordenada não existem para o agente. Informe objective/currentStep/nextAction junto da ação para eu retomar a tarefa daqui."
    );
  }

  // Canal de tela em outra instância: attach efêmero no mesmo browser
  // (sem disputar o lease) — antes caía em reserve(), que o gate recusava
  // por já existir sessão viva, e o agente "executava" sem agir.
  // "inspect" prefere o attach: ele lê a página REAL aberta (mesmo
  // browser nomeado); ensureSession com canal livre reabriria um
  // navegador novo em about:blank e o título viria vazio.
  const ephemeralRef: { current: ComputerSession | null } = { current: null };
  const attach = async () =>
    (ephemeralRef.current = await computerSessions
      .attachForAction(sessionConversationId, opts.userId)
      .catch(() => null));
  const ensure = async () =>
    computerSessions.ensureSession(sessionConversationId, opts.userId).catch(() => null);
  // Motivo da reserva TIPADO até o fim (fluxo completo 2026-12-28):
  // limite/cota/sem provedor não viram "sessão caiu" genérico nem
  // gastam retentativas contra um limite que não muda em segundos.
  type ReserveFailure = { reason: string; detail?: string };
  const reserveFailureRef: { current: ReserveFailure | null } = { current: null };
  const NON_TRANSIENT_RESERVE = new Set([
    "SESSION_LIMIT",
    "QUOTA_EXHAUSTED",
    "PROVIDER_UNCONFIGURED",
    "PERSISTENCE_UNAVAILABLE",
    "RESERVATION_CANCELLED",
    "BOT_ARCHIVED",
  ]);
  const reserve = async () =>
    computerSessions
      .reserve({ conversationId: sessionConversationId, userId: opts.userId, botId })
      .then(
        (r) => {
          if (r.ok) return r.session;
          reserveFailureRef.current = { reason: r.reason, detail: r.detail };
          return null;
        },
        () => null
      );
  const acquireSession = async () =>
    parsed.action.kind === "inspect" || parsed.action.kind === "read" || parsed.action.kind === "click" || parsed.action.kind === "type"
      ? ((await attach()) ?? (await ensure()) ?? (await reserve()))
      : ((await ensure()) ?? (await attach()) ?? (await reserve()));
  let session = await acquireSession();
  if (!session && !(reserveFailureRef.current && NON_TRANSIENT_RESERVE.has(reserveFailureRef.current.reason))) {
    // Recuperação real (bateria C, sala): sessão que caiu entre o
    // passo anterior e este é reaberta antes de declarar
    // indisponível — mesma verdade da sala e do chat principal.
    // Só falha transitória de canal retenta; limite/cota falham já.
    await new Promise((resolve) => setTimeout(resolve, 800));
    session = await acquireSession();
    if (!session && !(reserveFailureRef.current && NON_TRANSIENT_RESERVE.has(reserveFailureRef.current.reason))) {
      await new Promise((resolve) => setTimeout(resolve, 1600));
      session = await acquireSession();
    }
  }
  if (!session) {
    await ephemeralRef.current?.close().catch(() => undefined);
    // SESSÃO CAIU com alvo de login conhecido (host proibido/ML ou
    // intenção de login): a espera não morre com a sessão — nasce
    // run+gate manual_login NOMEADO pela plataforma mesmo sem sessão,
    // com orientação manual. Nada é guardado nem automatizado (#338
    // intacta: ML nunca oferece método/cofre, e sem sessão nenhuma
    // tela foi verificada para coletar credencial). Não-ML idem:
    // card nomeado + orientação manual nesta conversa.
    // Card de login SÓ com sessão viva em tela real de login
    // (prova Shopee 2026-12-28: gate manual sem navegador mandava
    // assumir um navegador inexistente). Sem sessão, falha nomeada
    // com o motivo REAL da reserva e nenhum gate inventado.
    if (reserveFailureRef.current && NON_TRANSIENT_RESERVE.has(reserveFailureRef.current.reason)) {
      const messages: Record<string, string> = {
        SESSION_LIMIT:
          reserveFailureRef.current.detail ??
          "O computador está aberto em outra conversa e não posso encerrá-la sozinho agora — encerre a anterior pelo painel para ligar aqui.",
        QUOTA_EXHAUSTED:
          "A cota gratuita do navegador acabou neste mês — novas sessões estão bloqueadas e nenhuma cobrança será feita.",
        PROVIDER_UNCONFIGURED:
          "O navegador hospedado não está configurado no servidor agora — nada foi executado.",
        PERSISTENCE_UNAVAILABLE:
          "Não consegui confirmar o estado do computador agora, então nada foi executado. Tente de novo em instantes.",
        RESERVATION_CANCELLED:
          "A reserva do computador foi encerrada durante a inicialização — peça para continuar que eu tento de novo.",
        BOT_ARCHIVED:
          "Este bot está arquivado: o computador permanece desligado até a restauração.",
      };
      return toolFailure(
        tool,
        reserveFailureRef.current.reason,
        messages[reserveFailureRef.current.reason] ??
          "Não consegui abrir o computador agora — peça para continuar que eu tento de novo."
      );
    }
    return toolFailure(
      tool,
      "SESSION_UNAVAILABLE",
      "A sessão do navegador caiu e não reabriu agora — peça para continuar que eu tento de novo a partir daqui."
    );
  }

  // Ref mutável: a recuperação de sessão caída troca a sessão no
  // meio do passo e os fechamentos leem sempre a vigente.
  const sessionRef: { current: ComputerSession } = { current: session };

  // CONFIRMAÇÃO DURÁVEL definitiva, com a sessão já garantida e ANTES de
  // qualquer comando: humano → pausa; não confirmado → nenhum CDP.
  const durable = await computerSessions
    .durableControllerState(sessionConversationId, opts.userId)
    .catch(() => "unknown" as const);
  if (durable !== "agent") {
    await ephemeralRef.current?.close().catch(() => undefined);
    return durable === "human"
      ? toolFailure(tool, "HUMAN_IN_CONTROL", "Controle humano ativo (durável) — agente pausado.")
      : toolFailure(
          tool,
          "CONTROL_UNCONFIRMED",
          "Não foi possível confirmar quem controla a máquina — nenhum comando CDP enviado."
        );
  }

  // FATIA A + F9: run vigente + claim tool_started registrados ANTES
  // de qualquer ação no navegador. Falha de registro = falha fechada:
  // nenhum comando é executado sem o estado gravado. O claim vai por
  // appendRunEvent direto (não recordToolStarted) porque só ele
  // devolve `duplicate` — é o que separa quem executa de quem chegou
  // duplicado na mesma identidade de passo.
  const explicitStepSeq =
    typeof opts.stepSeq === "number" &&
    Number.isInteger(opts.stepSeq) &&
    opts.stepSeq >= 0
      ? opts.stepSeq
      : null;
  let run: RunRecord;
  let stepId = "";
  let stepOccurrence = "";
  // Heartbeat do dono durante o passo; limpo no finally da execução.
  let stopOwnershipHeartbeat: (() => void) | null = null;
  try {
    run = await ensureRunForStep({
      userId: opts.userId,
      botId,
      conversationId: opts.conversationId,
      objective: parsed.objective?.trim() || "tarefa no navegador remoto",
      // stepSeq identifica passo DESTE run: retry dele nunca supersede
      // o próprio run como "pedido novo".
      explicitNewRequest:
        parsed.explicitNewRequest === true && explicitStepSeq === null,
      flowStartedAtMs: opts.flowStartedAtMs,
    });
    const store = getRunStore();
    const stepIdFor = (occurrence: string) =>
      deterministicComputerStepId({
        runId: run.id,
        epoch: run.epoch,
        tool,
        action: parsed.action,
        occurrence,
      });
    if (explicitStepSeq !== null) {
      stepOccurrence = `seq:${explicitStepSeq}`;
      stepId = stepIdFor(stepOccurrence);
      const finished = await store.getEventByIdempotencyKey(
        run.id,
        `${stepId}:tool_finished`
      );
      if (finished) {
        await ephemeralRef.current?.close().catch(() => undefined);
        return recordedStepResult(tool, finished);
      }
    } else {
      // Occurrence automática: primeira occ sem tool_finished. Passo
      // idêntico já concluído sobe a occurrence (repetido legítimo
      // executa); em voo mantém a occ e cai no claim duplicado abaixo.
      let occurrence = 0;
      for (;;) {
        stepOccurrence = `occ:${occurrence}`;
        stepId = stepIdFor(stepOccurrence);
        const finished = await store.getEventByIdempotencyKey(
          run.id,
          `${stepId}:tool_finished`
        );
        if (!finished) break;
        occurrence += 1;
        if (occurrence > 10_000) {
          throw new Error("occurrence de passo idêntico estourou o limite de sondagem");
        }
      }
    }
    // DONO DO RUN (PR-2): claim do lease ANTES de executar. Outro
    // worker com lease vigente = execução duplicada em outra
    // instância — não executa, não registra tool_started. Resultado
    // já registrado (stepSeq duplicado) voltou acima sem precisar do
    // lease: devolver o registrado não é executar de novo.
    const workerId = opts.workerId ?? getProcessWorkerId();
    const ownership = await claimRunOwnership(store, run.id, workerId, new Date());
    if (!ownership.claimed) {
      await ephemeralRef.current?.close().catch(() => undefined);
      return ownership.reason === "owned_by_other"
        ? toolFailure(
            tool,
            "RUN_OWNED_BY_OTHER",
            "Esta tarefa já está sendo executada por outro processo — não executei o passo duplicado. Confira o andamento dela antes de repetir."
          )
        : toolFailure(
            tool,
            "RUN_STATE_UNAVAILABLE",
            "Não consegui assumir a execução desta tarefa agora — nenhuma ação executada; tente de novo."
          );
    }
    run = ownership.run;
    const claim = await appendRunEvent(store, {
      runId: run.id,
      epoch: run.epoch,
      type: "tool_started",
      actor: "tool",
      correlationId: stepId,
      idempotencyKey: `${stepId}:tool_started`,
      payload: {
        tool: "computer",
        actionKind: parsed.action.kind,
        objective: parsed.objective,
        currentStep: parsed.currentStep,
        pageUrl:
          parsed.action.kind === "navigate" ? parsed.action.url : undefined,
        stepArgsHash: computerStepArgsHash(parsed.action),
        stepOccurrence,
      },
    });
    run = claim.run;
    if (claim.duplicate) {
      await ephemeralRef.current?.close().catch(() => undefined);
      // Corrida fechou entre a sondagem e o claim: se já terminou,
      // devolve o registrado; senão é passo em voo — não duplicar o
      // clique/digitação, erro retomável para o loop conferir depois.
      const finished = await store
        .getEventByIdempotencyKey(run.id, `${stepId}:tool_finished`)
        .catch(() => null);
      if (finished) return recordedStepResult(tool, finished);
      return toolFailure(
        tool,
        "STEP_IN_FLIGHT",
        "Um passo idêntico já está em execução neste run — não dupliquei a ação no navegador. Confira a tela/resultado dele antes de repetir; se for um passo novo de propósito, avance o contador do loop."
      );
    }
    // Passo vencedor: heartbeat renova o lease durante a ação (passo
    // longo não vira órfão); stop no finally da execução, sempre.
    stopOwnershipHeartbeat = startRunOwnershipHeartbeat(store, run.id, workerId);
  } catch (err) {
    await ephemeralRef.current?.close().catch(() => undefined);
    if (err instanceof RunFencedError) {
      return toolFailure(
        tool,
        err.kind === "stopped" ? "STOPPED_BY_USER" : "STEER_REDIRECTED",
        err.message
      );
    }
    return toolFailure(
      tool,
      "RUN_STATE_UNAVAILABLE",
      "Não consegui registrar o início deste passo no estado da missão — nenhuma ação executada; tente de novo."
    );
  }
  // tool_finished de cada saída; falha de registro vira falha nomeada
  // (nunca sucesso sem estado). Saída tardia de run superseded/parado é
  // descartada pelo fencing e registrada como tal.
  const finishStep = async (input: {
    ok: boolean;
    status?: string;
    error?: string;
    pageUrl?: string | null;
    pageTitle?: string | null;
  }): Promise<ToolResult | null> => {
    try {
      // Mesmo contrato do recordToolFinished (fencing descarta saída
      // tardia), com stepArgsHash/occurrence no payload para a
      // sondagem de occurrence e o resultado registrado do duplicado.
      let discarded = false;
      try {
        const appended = await appendRunEvent(getRunStore(), {
          runId: run.id,
          epoch: run.epoch,
          type: "tool_finished",
          actor: "tool",
          correlationId: stepId,
          idempotencyKey: `${stepId}:tool_finished`,
          payload: {
            tool: "computer",
            actionKind: parsed.action.kind,
            ok: input.ok,
            status: input.status,
            error: input.error,
            pageUrl: input.pageUrl ?? undefined,
            pageTitle: input.pageTitle ?? undefined,
            stepArgsHash: computerStepArgsHash(parsed.action),
            stepOccurrence,
          },
        });
        run = appended.run;
      } catch (err) {
        if (err instanceof StaleRunEpochError || err instanceof RunTransitionError) {
          discarded = true;
          run = (await getRunStore().getRun(run.id)) ?? run;
        } else {
          throw err;
        }
      }
      if (discarded) {
        // Saída tardia descartada pelo fencing: nomeia stop/steer e
        // NUNCA segue para gate/checkpoint/intervenção.
        return run.status === "stopped"
          ? toolFailure(tool, "STOPPED_BY_USER", RUN_STOPPED_MESSAGE)
          : toolFailure(tool, "STEER_REDIRECTED", RUN_STEER_MESSAGE);
      }
      return null;
    } catch {
      return toolFailure(
        tool,
        "RUN_STATE_UNAVAILABLE",
        "A ação terminou, mas não consegui registrar o resultado no estado da missão — confira a tela antes de repetir."
      );
    }
  };

  try {
    // let: recuperação de sessão caída (Fatia E) troca sessão/snapshot
    // no meio do passo; os fechamentos abaixo leem sempre o vigente.
    let snap = sessionRef.current.snapshot();
    // "inspect": lê a página atual sem navegar (refreshPageInfo vivo;
    // snapshot como fallback). about:blank = nenhuma página aberta —
    // declarado como tal, nunca como título inventado.
    let pageSnapshotText: string | null = null;
    let elementDetail: string | null = null;
    const actionFailureRef: { current: { error: string; message: string } | null } = { current: null };
    let destructiveAudit: string | null = null;
    let interventionFailed: unknown = null;
    // Click/type com sessão caída: reabrir para o próximo passo sem
    // repetir a ação (efeito pode já ter acontecido antes da queda).
    let sessionLostDuringAction = false;
    let snapshotKey = `${opts.conversationId}:${snap.sessionId ?? sessionConversationId}`;
    // Snapshot enxuto com diff após TODA ação (fecha Ler Tela → Loop):
    // navigate/click/type/scroll devolvem a tela, não só URL/título.
    const collectSnapshot = async (): Promise<PageSnapshot | null> => {
      if (!sessionRef.current.readPage) return null;
      const snapshot = await sessionRef.current.readPage().catch(() => null);
      if (!snapshot) return null;
      const previous = rememberSnapshot(snapshotKey, snapshot);
      pageSnapshotText = formatPageSnapshotDiff(previous, snapshot);
      return snapshot;
    };
    const pageInfoAfter = async (): Promise<ComputerActionResult> => {
      const info = sessionRef.current.refreshPageInfo
        ? await sessionRef.current.refreshPageInfo().catch(() => null)
        : null;
      const pageUrl = info?.pageUrl ?? sessionRef.current.snapshot().pageUrl ?? null;
      const pageTitle = info?.pageTitle ?? sessionRef.current.snapshot().pageTitle ?? null;
      const dom = pageUrl && pageUrl !== "about:blank" && sessionRef.current.detectLoginDom
        ? await sessionRef.current.detectLoginDom().catch(() => null) : null;
      return {
        pageUrl: pageUrl && pageUrl !== "about:blank" ? pageUrl : undefined,
        pageTitle: pageTitle ?? undefined,
        isLogin: Boolean(pageUrl && pageUrl !== "about:blank" &&
          (isLoginScreen(pageUrl, pageTitle) || (dom ? classifyDomLogin(dom) : false))),
      };
    };
    if (parsed.action.kind === "click" || parsed.action.kind === "type") {
      const act = parsed.action;
      let targetLabel = act.label ?? null;
      if ((!targetLabel || act.kind === "type") && sessionRef.current.readPage) {
        const pre = await sessionRef.current.readPage().catch(() => null);
        const target = pre ? matchPageElement(pre.elements, { index: act.index, label: act.label }) : null;
        if (target) {
          targetLabel = target.label;
          if (act.kind === "type" && isPasswordElement(target)) {
            const finishFailure = await finishStep({ ok: false, error: "PASSWORD_FIELD" });
            if (finishFailure) return finishFailure;
            return toolFailure(
              tool,
              "PASSWORD_FIELD",
              "Campo de senha nunca recebe digitação do agente — login só pelo card seguro/cofre ou você assumindo o navegador."
            );
          }
        }
        if (pre) {
          const previous = rememberSnapshot(snapshotKey, pre);
          pageSnapshotText = formatPageSnapshotDiff(previous, pre);
        }
      }
      const check = checkDestructiveAction({ label: targetLabel, objective: parsed.objective });
      if (check.destructive && !check.authorized) {
        const finishFailure = await finishStep({
          ok: true,
          status: "WAITING_HUMAN_CONFIRMATION",
          pageUrl: sessionRef.current.snapshot().pageUrl ?? null,
        });
        if (finishFailure) return finishFailure;
        await requestHumanIntervention(opts.conversationId, {
          kind: "confirmation",
          gateKind: "approval",
          pageUrl: sessionRef.current.snapshot().pageUrl ?? null,
          userId: opts.userId,
          botId,
          stepId,
          run: { id: run.id, epoch: run.epoch },
          reason: `Parei antes de uma ação de ${check.kind} ("${targetLabel}") que não estava autorizada no objetivo.`,
          instruction:
            "Assuma o navegador para fazer você mesmo, ou peça de novo autorizando essa ação explicitamente. Nada foi executado.",
          checkpoint: mergeCheckpoint(
            await getLatestCheckpoint(opts.conversationId).catch(() => null),
            { ...parsed, currentStep: `aguardando confirmação para ${check.kind}`, nextAction: "continuar após confirmação humana" },
            sessionRef.current.snapshot().pageUrl ?? null,
            snap.sessionId,
            sessionRef.current.snapshot().status
          ),
        }).catch((err: unknown) => { interventionFailed = err; });
        if (interventionFailed instanceof RunFencedError) return toolFailure(tool, interventionFailed.kind === "stopped" ? "STOPPED_BY_USER" : "STEER_REDIRECTED", interventionFailed.message);
        if (interventionFailed) return toolFailure(tool, "INTERVENTION_EMIT_FAILED", "Não consegui registrar o pedido de confirmação na conversa — nada foi executado; tente de novo.");
        return {
          ok: true, tool, input: "",
          output: JSON.stringify({
            status: "WAITING_HUMAN_CONFIRMATION",
            pageUrl: sessionRef.current.snapshot().pageUrl ?? null,
            detail: `Ação de ${check.kind} ("${targetLabel}") sem autorização no objetivo — nada executado; aguardando sua confirmação.`,
            ...(pageSnapshotText ? { page: pageSnapshotText } : {}),
          }),
          durationMs: 0,
        } satisfies ToolResult;
      }
      if (check.destructive && check.authorized && targetLabel) {
        destructiveAudit = destructiveAuditLine({
          kind: check.kind ?? "ação",
          label: targetLabel,
          pageUrl: sessionRef.current.snapshot().pageUrl ?? null,
          botId,
        });
      }
    }
    const executeActionOnce = async (): Promise<
      (ComputerActionResult & { pageBlank?: boolean }) | void
    > =>
      parsed.action.kind === "read" || parsed.action.kind === "click" || parsed.action.kind === "type"
        ? await (async () => {
            // Fluxo completo pós-login: ler a tela, identificar
            // botões/campos, clicar/digitar pelo elemento — descobrir
            // o site em vez de coordenada às cegas ou mandar manual.
            const act = parsed.action;
            if (act.kind === "read") {
              const snapshot = sessionRef.current.readPage
                ? await sessionRef.current.readPage().catch(() => null)
                : null;
              if (!snapshot) {
                elementDetail = "leitura de tela indisponível nesta sessão — tente inspect/navigate";
                return pageInfoAfter();
              }
              pageSnapshotText = formatPageSnapshotDiff(rememberSnapshot(snapshotKey, snapshot), snapshot);
              const info = await pageInfoAfter();
              return { ...info, pageUrl: snapshot.url ?? info.pageUrl, pageTitle: snapshot.title ?? info.pageTitle };
            }
            if (act.kind === "click") {
              const outcome: { clicked: boolean; label?: string; error?: string } = sessionRef.current.clickElement
                ? await sessionRef.current.clickElement({ index: act.index, label: act.label })
                    .catch((e: unknown) => ({ clicked: false, error: e instanceof Error ? e.message : "clique falhou" }))
                : { clicked: false, error: "clique por elemento indisponível nesta sessão" };
              elementDetail = outcome.clicked
                ? `clicou em "${outcome.label ?? act.label ?? act.index}"`
                : `clique não executou: ${outcome.error ?? "elemento não encontrado"}`;
              if (!outcome.clicked && isSessionLostError(outcome.error ?? "")) {
                sessionLostDuringAction = true;
                actionFailureRef.current = {
                  error: "SESSION_UNAVAILABLE",
                  message:
                    "A sessão do navegador caiu no meio do clique e eu reabri uma nova, mas não repeti o clique sozinho para não duplicar o efeito — confira a tela e me peça para continuar.",
                };
              } else if (!outcome.clicked) {
                actionFailureRef.current = {
                  error: "ELEMENT_NOT_FOUND",
                  message: `clique não executou: ${outcome.error ?? "elemento não encontrado"} — reler a tela e tentar outro elemento/rótulo`,
                };
              }
              return pageInfoAfter();
            }
            if (act.kind !== "type") return pageInfoAfter();
            const outcome: { typed: boolean; label?: string; error?: string } = sessionRef.current.typeIntoElement
              ? await sessionRef.current.typeIntoElement(
                  { index: act.index, label: act.label },
                  act.text,
                  { submit: act.submit }
                ).catch((e: unknown) => ({ typed: false, error: e instanceof Error ? e.message : "digitação falhou" }))
              : { typed: false, error: "digitação por elemento indisponível nesta sessão" };
            elementDetail = outcome.typed
              ? `digitou no campo "${outcome.label ?? act.label ?? act.index}"${act.submit ? " e enviou (Enter)" : ""}`
              : `digitação não executou: ${outcome.error ?? "campo não encontrado"}`;
            if (!outcome.typed && isSessionLostError(outcome.error ?? "")) {
              sessionLostDuringAction = true;
              actionFailureRef.current = {
                error: "SESSION_UNAVAILABLE",
                message:
                  "A sessão do navegador caiu no meio da digitação e eu reabri uma nova, mas não repeti a digitação sozinho para não duplicar o efeito — confira a tela e me peça para continuar.",
              };
            } else if (!outcome.typed) {
              actionFailureRef.current = {
                error: "ELEMENT_NOT_FOUND",
                message: `digitação não executou: ${outcome.error ?? "campo não encontrado"} — reler a tela e tentar outro campo/rótulo`,
              };
            }
            return pageInfoAfter();
          })()
        : parsed.action.kind === "inspect"
        ? await (async () => {
            const info = sessionRef.current.refreshPageInfo
              ? await sessionRef.current.refreshPageInfo().catch(() => null)
              : null;
            const pageUrl = info?.pageUrl ?? snap.pageUrl ?? null;
            const pageTitle = info?.pageTitle ?? snap.pageTitle ?? null;
            const blank = !pageUrl || pageUrl === "about:blank";
            const dom = !blank && sessionRef.current.detectLoginDom
              ? await sessionRef.current.detectLoginDom().catch(() => null) : null;
            return {
              pageUrl: blank ? undefined : pageUrl,
              pageTitle: blank ? undefined : pageTitle ?? undefined,
              isLogin: !blank && (isLoginScreen(pageUrl, pageTitle) || (dom ? classifyDomLogin(dom) : false)),
              pageBlank: blank,
            };
          })()
        : await sessionRef.current.executeAction(parsed.action);

    // RECUPERAÇÃO DE SESSÃO (Fatia E): sessão que cai NO MEIO da ação
    // (SESSION_NOT_FOUND/SESSION_UNAVAILABLE do provedor) é reaberta
    // uma vez. Ação idempotente (navigate/inspect/read) repete uma
    // vez na sessão nova; click/type/scroll NÃO repetem (efeito pode
    // já ter acontecido) — falham nomeados com a sessão já reaberta
    // para o próximo passo. Segurança #338 intacta: antes de repetir,
    // o controle durável é reconfirmado como do agente, e as paradas
    // de login/desafio/confirmação abaixo valem igual na repetição.
    const reacquireSession = async (): Promise<boolean> => {
      const oldEphemeral = ephemeralRef.current;
      const recovered = await acquireSession().catch(() => null);
      if (!recovered) return false;
      sessionRef.current = recovered;
      snap = sessionRef.current.snapshot();
      snapshotKey = `${opts.conversationId}:${snap.sessionId ?? sessionConversationId}`;
      if (oldEphemeral && ephemeralRef.current !== oldEphemeral) {
        await oldEphemeral.close().catch(() => undefined);
      }
      return true;
    };
    // Fencing imediatamente antes da ação: stop/steer durante a
    // aquisição da sessão/leitura prévia barram o comando.
    const fenceBefore = await runFenceState(run).catch(() => null);
    if (!fenceBefore) {
      return toolFailure(
        tool,
        "RUN_STATE_UNAVAILABLE",
        "Não consegui confirmar o estado da execução — nenhuma ação executada; tente de novo."
      );
    }
    if (fenceBefore.fenced) {
      const finishFailure = await finishStep({
        ok: false,
        error: fenceBefore.kind === "stopped" ? "STOPPED_BY_USER" : "STEER_REDIRECTED",
      });
      return (
        finishFailure ??
        toolFailure(
          tool,
          fenceBefore.kind === "stopped" ? "STOPPED_BY_USER" : "STEER_REDIRECTED",
          fenceBefore.kind === "stopped" ? RUN_STOPPED_MESSAGE : RUN_STEER_MESSAGE
        )
      );
    }
    let result: (ComputerActionResult & { pageBlank?: boolean }) | void;
    try {
      result = await executeActionOnce();
    } catch (err) {
      if (!isSessionLostError(err)) throw err;
      if (!(await reacquireSession())) {
        throw new SessionLostNamedError(
          "A sessão do navegador caiu no meio da ação e não reabriu agora — peça para continuar que eu tento de novo a partir daqui."
        );
      }
      const durableAfterRecovery = await computerSessions
        .durableControllerState(sessionConversationId, opts.userId)
        .catch(() => "unknown" as const);
      if (durableAfterRecovery !== "agent") {
        throw new SessionLostNamedError(
          durableAfterRecovery === "human"
            ? "A sessão do navegador caiu, reabri uma nova e você está no controle — não executei nada; devolva o controle que eu continuo."
            : "A sessão do navegador caiu e reabri uma nova, mas não consegui confirmar quem controla a máquina — nenhum comando enviado; tente de novo em instantes."
        );
      }
      if (!canRetryAfterSessionLoss(parsed.action.kind)) {
        throw new SessionLostNamedError(
          "A sessão do navegador caiu no meio da ação e eu reabri uma nova, mas não repeti a ação sozinho para não duplicar o efeito — confira a tela e me peça para continuar."
        );
      }
      elementDetail = null;
      pageSnapshotText = null;
      actionFailureRef.current = null;
      result = await executeActionOnce();
    }
    // Fencing depois da ação: stop/steer no meio do passo descartam
    // a saída tardia — sem snapshot/cookie/checkpoint/gate pós-stop.
    const fenceAfter = await runFenceState(run).catch(() => null);
    if (fenceAfter?.fenced) {
      const finishFailure = await finishStep({
        ok: false,
        error: fenceAfter.kind === "stopped" ? "STOPPED_BY_USER" : "STEER_REDIRECTED",
        pageUrl: result?.pageUrl ?? null,
        pageTitle: result?.pageTitle ?? null,
      });
      return (
        finishFailure ??
        toolFailure(
          tool,
          fenceAfter.kind === "stopped" ? "STOPPED_BY_USER" : "STEER_REDIRECTED",
          fenceAfter.kind === "stopped" ? RUN_STOPPED_MESSAGE : RUN_STEER_MESSAGE
        )
      );
    }
    if (sessionLostDuringAction) {
      // Click/type: sessão reaberta para o próximo passo; a falha
      // nomeada já está em actionFailureRef e sai pelo caminho normal.
      await reacquireSession();
    }
    const sessionId = snap.sessionId;
    let afterSnapshot = sessionLostDuringAction ? null : await collectSnapshot();
    // Intersticial determinístico (Shopee 2026-12-28): idioma →
    // cookies → Entre até login real, sem loop do modelo até timeout.
    // Pós-condição obrigatória: "dispensado" só com o overlay sumido
    // no snapshot seguinte; clique sem efeito retenta uma vez e,
    // persistindo, NOMEIA a falha (nunca afirma dispensa que não
    // houve — Shopee pós-#379). Overlay presente sem clique coletado
    // também nomeia. Formulário real: idioma/cookies dispensam,
    // Entre nunca clica com senha na tela.
    let overlayFailure: string | null = null;
    const overlayFailedKinds = new Set<string>();
    const dismissInterstitials = async (
      snapshot: PageSnapshot | null
    ): Promise<PageSnapshot | null> => {
      let current = snapshot;
      const attempts = new Map<string, number>();
      for (let hop = 0; hop < 8 && current && sessionRef.current.clickElement; hop++) {
        const next = interstitialNextClick(current, {
          wantsAccount: objectiveRequiresAccount(`${parsed.objective ?? ""} ${parsed.currentStep ?? ""} ${parsed.nextAction ?? ""}`),
        });
        if (!next) {
          const overlay = interstitialOverlayPresent(current);
          if (overlay.language || overlay.cookies) {
            const which = overlay.language ? "seletor de idioma" : "banner de cookies";
            overlayFailure = `${which} continua sobre a tela e nenhum clique coletado o dispensa`;
            const note = `${overlayFailure} — dispensa não confirmada`;
            elementDetail = elementDetail ? `${elementDetail}; ${note}` : note;
          }
          break;
        }
        // Falha já nomeada neste passo: re-checagem tardia não
        // repete clique que já provou não ter efeito.
        if (overlayFailedKinds.has(next.kind)) break;
        const before = current;
        let outcome = await sessionRef.current.clickElement({ label: next.label }).catch(() => null);
        if (!outcome?.clicked && isSessionLostError(outcome?.error ?? "")) {
          // Conexão caiu dispensando overlay: reabre e retenta o clique
          // idempotente de dispensa uma vez, sem repetir ação do site.
          if (await reacquireSession()) {
            outcome = await sessionRef.current.clickElement?.({ label: next.label }).catch(() => null) ?? null;
          }
        }
        if (!outcome?.clicked) {
          const note = `intersticial ${next.kind} visível mas clique em "${next.label}" não executou`;
          overlayFailure = note;
          overlayFailedKinds.add(next.kind);
          elementDetail = elementDetail ? `${elementDetail}; ${note}` : note;
          break;
        }
        current = (await collectSnapshot()) ?? current;
        if (!interstitialClickEffective(next.kind, before, current)) {
          const tried = (attempts.get(next.kind) ?? 0) + 1;
          attempts.set(next.kind, tried);
          if (tried < 2) continue;
          const which =
            next.kind === "language" ? "seletor de idioma"
            : next.kind === "cookies" ? "banner de cookies"
            : `botão "${next.label}"`;
          overlayFailure = `${which} continua sobre a tela após clique em "${next.label}"`;
          overlayFailedKinds.add(next.kind);
          const note = `${overlayFailure} — dispensa não confirmada`;
          elementDetail = elementDetail ? `${elementDetail}; ${note}` : note;
          break;
        }
        const note = next.kind === "language" ? "seletor de idioma dispensado (Português (BR))"
          : next.kind === "cookies" ? "banner de cookies dispensado"
          : `clicou "${next.label}" rumo ao login`;
        elementDetail = elementDetail ? `${elementDetail}; ${note}` : note;
        // Não para no "Entre": idioma/cookies podem surgir sobre o
        // formulário real e dispensam antes do card seguro.
        const url = current?.url ?? result?.pageUrl ?? null;
        const hasPassword = current?.elements.some((el) => (el.inputType ?? "").toLowerCase() === "password");
        if (result && url) result = { ...result, pageUrl: url, pageTitle: current?.title ?? result.pageTitle,
          isLogin: Boolean(result.isLogin || hasPassword || isLoginScreen(url, current?.title)) };
      }
      return current;
    };
    afterSnapshot = await dismissInterstitials(afterSnapshot);
    // Modal tardio: antes do card de login nascer, espera curta e
    // re-checa overlay que renderizou depois do snapshot imediato.
    if (result?.isLogin && sessionRef.current.readPage && !sessionLostDuringAction) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      const late = await collectSnapshot();
      if (late) {
        const overlay = interstitialOverlayPresent(late);
        afterSnapshot = overlay.language || overlay.cookies
          ? await dismissInterstitials(late)
          : late;
        const url = afterSnapshot?.url ?? result.pageUrl ?? null;
        if (url) result = { ...result, pageUrl: url, pageTitle: afterSnapshot?.title ?? result.pageTitle };
      }
    }
    const challenge = detectHumanChallenge({
      text: afterSnapshot?.text ?? pageSnapshotText,
      pageUrl: result?.pageUrl ?? afterSnapshot?.url,
      pageTitle: result?.pageTitle ?? afterSnapshot?.title,
    });
    if (destructiveAudit && !actionFailureRef.current) {
      await emitObservation({
        conversationId: opts.conversationId,
        tool: "computer",
        ok: true,
        outputOrError: destructiveAudit,
        source: "computer_audit",
      }).catch(() => undefined);
    }
    if (opts.conversationId) {
      const updated = mergeCheckpoint(
        await getLatestCheckpoint(opts.conversationId).catch(() => null),
        parsed,
        result?.pageUrl ?? null,
        sessionId,
        sessionRef.current.snapshot().status
      );
      if (result?.pageUrl || parsed.objective) {
        updated.completedActions = [
          ...updated.completedActions,
          (parsed.action.kind === "navigate"
            ? `navegou para ${parsed.action.url}`
            : parsed.action.kind === "inspect" || parsed.action.kind === "read"
              ? `leu a tela${result?.pageTitle ? ` (“${result.pageTitle}”)` : ""}`
              : parsed.action.kind === "click" || parsed.action.kind === "type"
                ? (elementDetail ?? parsed.action.kind)
              : `rolou a tela em (${parsed.action.kind === "scroll" ? `${parsed.action.x},${parsed.action.y}` : "página"})`)
            + (result?.isLogin ? " → tela de login detectada" : ""),
        ].slice(-20);
      }
      await saveComputerCheckpoint(opts.conversationId, updated).catch(() => undefined);
      // Sessão do bot vinculada a outra conversa: o mesmo checkpoint vai
      // para lá também, para a retomada pela sala/conversa da sessão não
      // partir de um objetivo velho.
      if (sessionConversationId !== opts.conversationId) {
        await saveComputerCheckpoint(sessionConversationId, updated).catch(() => undefined);
      }
    }

    if (challenge && !result?.isLogin) {
      const finishFailure = await finishStep({
        ok: true,
        status: "WAITING_HUMAN_CHALLENGE",
        pageUrl: result?.pageUrl ?? afterSnapshot?.url ?? null,
        pageTitle: result?.pageTitle ?? afterSnapshot?.title ?? null,
      });
      if (finishFailure) return finishFailure;
      await requestHumanIntervention(opts.conversationId, {
        kind: "challenge",
        gateKind: "challenge",
        pageUrl: result?.pageUrl ?? afterSnapshot?.url ?? null,
        userId: opts.userId,
        botId,
        stepId,
        run: { id: run.id, epoch: run.epoch },
        reason: `Parei porque a página pediu ${challenge}.`,
        instruction:
          "Assuma o navegador, resolva a verificação e devolva o controle — eu retomo o objetivo daqui. Nunca cole código/senha no chat.",
        checkpoint: mergeCheckpoint(
          await getLatestCheckpoint(opts.conversationId).catch(() => null),
          { ...parsed, currentStep: `aguardando você resolver: ${challenge}`, nextAction: "continuar a tarefa após a devolução do controle" },
          result?.pageUrl ?? afterSnapshot?.url ?? null,
          sessionId,
          sessionRef.current.snapshot().status
        ),
      }).catch((err: unknown) => { interventionFailed = err; });
      if (interventionFailed instanceof RunFencedError) return toolFailure(tool, interventionFailed.kind === "stopped" ? "STOPPED_BY_USER" : "STEER_REDIRECTED", interventionFailed.message);
        if (interventionFailed) return toolFailure(tool, "INTERVENTION_EMIT_FAILED", "A página pediu verificação, mas não consegui registrar o pedido na conversa — assuma o navegador para resolver.");
      return {
        ok: true, tool, input: "",
        output: JSON.stringify({
          status: "WAITING_HUMAN_CHALLENGE",
          pageUrl: result?.pageUrl ?? afterSnapshot?.url ?? null,
          detail: `A página pediu ${challenge} — aguardando você no navegador; depois eu retomo sozinho.`,
          ...(pageSnapshotText ? { page: pageSnapshotText } : {}),
        }),
        durationMs: 0,
      } satisfies ToolResult;
    }

    if (result?.isLogin && result.pageUrl) {
      // F6: consulta o cofre do bot ANTES do handoff. Com mandato,
      // loga sozinho server-side e continua; sem, card seguro na
      // conversa atual pergunta o método (F5) — nunca senha no chat.
      const attempt = await attemptAssistedLogin({
        userId: opts.userId, botId, session: sessionRef.current, pageUrl: result.pageUrl,
      }).catch(() => null);
      if (attempt?.status === "logged_in") {
        await collectSnapshot();
        const finishFailure = await finishStep({
          ok: true,
          status: "ACTION_OK",
          pageUrl: attempt.pageUrl,
        });
        if (finishFailure) return finishFailure;
        return {
          ok: true, tool, input: "",
          output: JSON.stringify({
            status: "ACTION_OK", loginAssisted: true, pageUrl: attempt.pageUrl,
            detail: attempt.detail + " Continue a tarefa.",
            ...(pageSnapshotText ? { page: pageSnapshotText } : {}),
          }),
          durationMs: 0,
        } satisfies ToolResult;
      }
      const manualOnly = isAutomatedLoginForbiddenHost(result.pageUrl);
      // Reason nomeia a plataforma (gatePlatformLabel: "da Kiwify"),
      // nunca o hostname pelado (dashboard.*.kiwify.*).
      const platform = gatePlatformLabel(result.pageUrl);
      const where = loginPlatformPhrase(platform);
      const finishFailure = await finishStep({
        ok: true,
        status: "WAITING_HUMAN_LOGIN",
        pageUrl: result.pageUrl,
        pageTitle: result.pageTitle ?? null,
      });
      if (finishFailure) return finishFailure;
      await requestHumanIntervention(opts.conversationId, {
        kind: "login",
        gateKind: gateKindForIntervention({
          kind: "login",
          manualOnly,
          method: attempt?.status === "email_code" ? "email_code" : null,
        }),
        pageUrl: result.pageUrl,
        userId: opts.userId,
        botId,
        stepId,
        run: { id: run.id, epoch: run.epoch },
        reason: (manualOnly
          ? `Parei numa tela de login${where}. Login manual direto no navegador, sem guardar nada.`
          : `Parei numa tela de login${where}. ${attempt?.detail ?? "Card seguro na conversa para guardar o login."}`)
          + (overlayFailure
            ? ` Atenção: ${overlayFailure} — ao assumir, dispense-o na tela antes de entrar.`
            : ""),
        instruction: manualOnly
          ? "Card de login manual nesta conversa: assuma o controle, entre você mesmo DIRETO no navegador e devolva o controle. Nada é guardado; NUNCA cole senha ou token no chat."
          : "Use o card seguro nesta conversa (email/senha ou email/código) ou assuma o controle e faça o login DIRETO no navegador isolado. NUNCA cole senha ou token no chat.",
        checkpoint: mergeCheckpoint(
          await getLatestCheckpoint(opts.conversationId).catch(() => null),
          { ...parsed, currentStep: "aguardando login do usuário na página de login", nextAction: "continuar a tarefa após o login (sessão autenticada viva no navegador)" },
          result.pageUrl,
          sessionId,
          sessionRef.current.snapshot().status
        ),
      }).catch((err: unknown) => { interventionFailed = err; });
      if (interventionFailed instanceof RunFencedError) return toolFailure(tool, interventionFailed.kind === "stopped" ? "STOPPED_BY_USER" : "STEER_REDIRECTED", interventionFailed.message);
        if (interventionFailed) return toolFailure(tool, "INTERVENTION_EMIT_FAILED", "Tela de login detectada, mas não consegui mostrar o card seguro na conversa — tente de novo ou assuma o navegador para logar direto.");
      return {
        ok: true,
        tool,
        input: "",
        output: JSON.stringify({
          status: "WAITING_HUMAN_LOGIN",
          pageUrl: result.pageUrl,
          ...(manualOnly ? { manualLogin: true } : {}),
          detail: (manualOnly
            ? "Tela de login manual detectada. Card de login manual na conversa atual; nada é guardado e eu retomo a tarefa após a devolução."
            : "Tela de login detectada e conta guardada consultada. Card seguro na conversa atual pergunta o método; após salvar, o login é feito e eu retomo a tarefa daqui.")
            + (overlayFailure ? ` Overlay não dispensado: ${overlayFailure}.` : ""),
          ...(pageSnapshotText ? { page: pageSnapshotText } : {}),
        }),
        durationMs: 0,
      } satisfies ToolResult;
    }

    if (actionFailureRef.current) {
      const finishFailure = await finishStep({
        ok: false,
        error: actionFailureRef.current.error,
        pageUrl: result?.pageUrl ?? null,
        pageTitle: result?.pageTitle ?? null,
      });
      if (finishFailure) return finishFailure;
      return toolFailure(
        tool,
        actionFailureRef.current.error,
        pageSnapshotText
          ? `${actionFailureRef.current.message}\nTela atual:\n${pageSnapshotText}`
          : actionFailureRef.current.message
      );
    }

    const finishFailure = await finishStep({
      ok: true,
      status: "ACTION_OK",
      pageUrl: result?.pageUrl ?? null,
      pageTitle: result?.pageTitle ?? null,
    });
    if (finishFailure) return finishFailure;
    return {
      ok: true,
      tool,
      input: "",
      output: JSON.stringify({
        status: "ACTION_OK",
        pageUrl: result?.pageUrl ?? null,
        pageTitle: result?.pageTitle ?? null,
        ...(elementDetail ? { detail: elementDetail } : {}),
        ...(pageSnapshotText ? { page: pageSnapshotText } : {}),
        ...(result?.pageBlank
          ? {
              pageBlank: true,
              detail:
                "Nenhuma página aberta no navegador (about:blank) — não há título para ler; peça uma URL ou navegue se o pedido trouxer uma.",
            }
          : {}),
      }),
      durationMs: 0,
    } satisfies ToolResult;
  } catch (error) {
    // Sessão caída (inclusive na repetição após reabrir) sai nomeada,
    // nunca como erro cru do provedor.
    if (error instanceof SessionLostNamedError || isSessionLostError(error)) {
      const finishFailure = await finishStep({ ok: false, error: "SESSION_UNAVAILABLE" });
      if (finishFailure) return finishFailure;
      return toolFailure(
        tool,
        "SESSION_UNAVAILABLE",
        error instanceof SessionLostNamedError
          ? error.message
          : "A sessão do navegador caiu e não se recuperou agora — peça para continuar que eu tento de novo a partir daqui."
      );
    }
    const finishFailure = await finishStep({ ok: false, error: "ACTION_FAILED" });
    if (finishFailure) return finishFailure;
    return toolFailure(
      tool,
      "ACTION_FAILED",
      error instanceof Error ? error.message : "falha ao executar ação no navegador remoto"
    );
  } finally {
    stopOwnershipHeartbeat?.();
    await ephemeralRef.current?.close().catch(() => undefined);
  }
}
