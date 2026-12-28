/**
 * Chat Build Runtime — criação de sistemas DENTRO da conversa.
 *
 * Separación definitiva com o Cockpit:
 *  - NÃO cria mission, NÃO enfileira runtime job, NÃO grava evidence de missão.
 *  - Executa um loop agêntico curto (modelo → tool → resultado → modelo) com
 *    tools SANDBOXADAS no namespace da conversa (filesystem, note, process e
 *    exports locais). Escritas externas de conector NÃO passam por aqui; elas
 *    continuam nos runners do chat com Write Gate (aprovação no próprio Chat).
 *  - Continuidade: os arquivos vivem no sandbox por conversationId; mensagens
 *    seguintes ("corrija este sistema") retomam o mesmo namespace.
 *
 * Proteções preservadas: sandbox de filesystem (caminhos relativos, sandbox por
 * usuário+execução), process allowlisted e env-gated, sem rede em tools locais,
 * e writes externos sempre com gate contextual.
 */

import { chatCompletion } from "@/lib/runtime/model/client";
import { classifyModelError } from "@/lib/runtime/model/modelCall";
import {
  pickFallbackConfigs,
  shouldAttemptModelFallback,
} from "@/lib/runtime/model/resolveConfig";
import { attemptWithModelFallback, type ModelAttemptResult } from "./emptyAnswer";
import { gatePlatformLabel, plainComputerError } from "@/lib/computer/sessionPhase";
import { loginPlatformPhrase } from "./humanizeActivity";
import type {
  ModelConfig,
  ModelMessage,
  ModelStepResult,
} from "@/lib/runtime/model/types";
import { runNote } from "@/lib/runtime/tools/note";
import { runFilesystem } from "@/lib/runtime/tools/filesystem";
import { runProcess } from "@/lib/runtime/tools/process";
import { runExportTool } from "@/lib/runtime/tools/export";
import { runComputerAgentStep } from "./computerAgentTool";
import { getPendingLoginIntervention } from "./computerFlow";
import {
  conversationStoppedAfter,
  recordObservationForConversation,
  recordRunOutcomeForConversation,
  recordTakeoverForConversation,
  type RunIdentity,
} from "@/lib/runs/runRecorder";
import { getRunStore } from "@/lib/runs/runStore";
import {
  getProcessWorkerId,
  startRunOwnershipHeartbeat,
} from "@/lib/runs/runOwner";
import { isAutomatedLoginForbiddenHost } from "@/lib/computer/loginDetect";
import { runGithub } from "@/lib/runtime/tools/github";
import { runVercel } from "@/lib/runtime/tools/vercel";
import {
  persistChatBuildArtifacts,
  readChatBuildSandboxFiles,
  restoreChatBuildArtifacts,
} from "./buildDelivery";
import {
  formatVerifyReport,
  verifyDeployUrl,
  verifyGeneratedFiles,
  type VerifyReport,
} from "./buildVerify";
import type { ToolResult } from "@/lib/runtime/tools/types";
import { buildBrowserAgentSystemPrompt, buildChatBuildSystemPrompt } from "./buildPrompt";
import { shortUrlForDisplay } from "./shortUrl";
import { cutHistoryAfterStopBoundary } from "./turnContext";
import {
  emitComputerState,
  getComputerController,
  tryAcquireConversationBuild,
  releaseConversationBuild,
} from "./computer";
import { computerSessions } from "@/lib/computer/sessionManager";
import {
  chooseCheapStepModel,
  classifyRecovery,
  evaluateBrowserObjective,
  failureFingerprint,
  loopContinueInstruction,
  type AgentLoopState,
  type LoopEvidence,
} from "./agentLoopState";
import { buildLiveStateBlock } from "@/lib/agente/nixPrompt";
import {
  emitAction,
  emitObservation,
} from "@/lib/events/appendConversationEvent";

function envPositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/**
 * Limites do fluxo de criação no Chat. Configuráveis por ambiente (ex.: um
 * worker dedicado pode subir bem mais); os defaults permitem builds reais de
 * sistemas pequenos/médios com continuidade (o sandbox persiste entre mensagens).
 */
export const CHAT_BUILD_MAX_ITERATIONS = envPositiveInt(
  process.env.CHAT_BUILD_MAX_ITERATIONS,
  40
);
export const CHAT_BUILD_MAX_DURATION_MS = envPositiveInt(
  process.env.CHAT_BUILD_MAX_DURATION_MS,
  180_000
);

/** Tools disponíveis no fluxo de criação do Chat (sandboxadas). */
export const CHAT_BUILD_TOOLS = [
  "filesystem",
  "note",
  "process",
  "files.export_markdown",
  "files.export_html",
  "computer",
  "github",
  "vercel",
] as const;

export type BuildStep = {
  tool: string;
  ok: boolean;
  detail: string;
};

export type ChatBuildResult = {
  executed: true;
  iterations: number;
  steps: BuildStep[];
  files: Array<{ path: string; size?: number }>;
  finalText: string;
  notice: string;
  /** True quando o usuário assumiu o controle e o fluxo parou na fronteira de passo. */
  pausedForHuman?: boolean;
  /**
   * Estado do ciclo de vida (execução durável):
   *  - completed: critério natural de parada (modelo sem nova tool);
   *  - continuing: orçamento esgotado com trabalho pendente → retomada
   *    automática via job durável (kind "chat_build") com checkpoint;
   *  - paused_for_human: usuário assumiu o controle;
   *  - failed: falha terminal reportada pelo worker.
   */
  status?:
    | "completed"
    | "continuing"
    | "paused_for_human"
    | "waiting_approval"
    | "waiting_login"
    | "waiting_human"
    | "blocked"
    | "stopped"
    | "failed";
  /** Estado fino do loop do agente (máquina de estados aprovada). */
  loopState?: AgentLoopState;
  /** Evidência verificável observada (URL/título/snapshot), quando houver. */
  evidence?: LoopEvidence;
  pendingGate?: { gateId: string; provider: string; capability: string } | null;
  /** Checkpoint para retomada automática quando status === "continuing". */
  continuationState?: PersistedChatBuildState | null;
  /** Arquivos entregues como artifacts acessíveis (tabela artifacts). */
  artifactsPersisted?: number;
};

/** Estado serializável do build, persistido no payload do runtime job. */
export type PersistedChatBuildState = {
  iterations: number;
  files: Array<{ path: string; size?: number }>;
  toolContextMessages: ModelMessage[];
  pendingGate?: { gateId: string; provider: string; capability: string } | null;
  /** Fatias de orçamento já consumidas neste objetivo (browser). */
  browserSlices?: number;
  /**
   * Próximo stepSeq do passo de computador (PR-2 F9): monotônico
   * entre fatias do mesmo objetivo — passo da fatia seguinte nunca
   * reusa a identidade de um passo já concluído da anterior.
   */
  computerStepSeq?: number;
};

/** GATE_PENDING do guard de escrita: nada executou; o build PAUSA aqui. */
export function parseGatePending(output: string): { gateId: string; capability: string } | null {
  if (!output.startsWith("GATE_PENDING")) return null;
  const gateId = output.match(/gate_id:\s*(\S+)/)?.[1] ?? "";
  const capability = output.match(/capability:\s*(\S+)/)?.[1] ?? "";
  return gateId ? { gateId, capability } : null;
}

/** Status interno da tool computer (parada dura do loop, igual ao gate). */
export function parseComputerToolStatus(output: string): string | null {
  try {
    const parsed = JSON.parse(output) as unknown;
    if (isRecord(parsed) && typeof parsed.status === "string") return parsed.status;
  } catch {
    return null;
  }
  return null;
}

/**
 * Entrada de login visível no snapshot quando o objetivo exige conta.
 * Clique determinístico até a tela de login: depender só do modelo
 * escolher o clique fez o loop morrer na home por orçamento antes do
 * gate disparar (bateria 2026-12-19). O clique passa pela mesma
 * tool/gate de sempre — no Mercado Livre ele só chega à tela e para
 * no login manual (#338: nunca guardar/automatizar a sessão).
 *
 * Variantes reais de cabeçalho (bateria #349, ML): "Entre", "Acesse",
 * "Entre na sua conta", "Acesse sua conta", "Faça login" — e link
 * com rótulo genérico cujo href aponta para a tela de login
 * (/login, /signin, /auth, /entrar...). Cadastro ("Crie a sua
 * conta"), contato e sair nunca são entrada de login.
 */
export function findLoginEntryLabel(
  snapshotText: string | null | undefined,
  objective: string
): string | null {
  if (!snapshotText) return null;
  if (
    !/\b(login|entrar|entre|acessar|acesse|conta|produtos?|checkout|pedidos?|vendas?|afiliados?|compras?|an[úu]ncios?|publicar|vender)\b/i.test(
      objective
    )
  ) {
    return null;
  }
  const elements = [
    ...snapshotText.matchAll(
      /\[\d+\]\s+\w+\s+"([^"]{1,80})"(?:\s*\(([^)]*)\))?/g
    ),
  ].map((m) => ({
    label: m[1].trim(),
    href: m[2]?.match(/href=([^\s)]+)/)?.[1] ?? null,
  }));
  const excluded =
    /^(?:criar|crie|cadastre|cadastrar|registre|registrar|entre em contato|fale conosco|sair|logout|log out)\b/i;
  const entry =
    /^(?:entrar|entre|acessar|acesse|login|log in|sign in|fa[çc]a login|fazer login|j[áa] tenho conta|j[áa] sou cadastrado|minha conta|(?:entrar|entre|acessar|acesse)(?: na| em| a)? (?:sua |minha )?conta|entrar na conta|acessar a conta|ol[áa],? (?:fa[çc]a (?:seu )?login|entre|acesse))$/i;
  const byLabel = elements.find(
    (el) => !excluded.test(el.label) && entry.test(el.label)
  );
  if (byLabel) return byLabel.label;
  // Rótulo genérico, destino de login: o href decide.
  const loginHref =
    /(?:^|[/._-])(?:login|signin|sign-in|auth|entrar|acesso|acessar)(?:[/._?#=-]|$)/i;
  const byHref = elements.find(
    (el) =>
      el.href &&
      !excluded.test(el.label) &&
      !/ajuda|help|suporte|contato/i.test(el.label) &&
      loginHref.test(el.href)
  );
  return byHref?.label ?? null;
}

/** Evidência observada de um output da tool computer (nunca invenção). */
export function evidenceFromComputerOutput(output: string): LoopEvidence {
  try {
    const parsed = JSON.parse(output) as unknown;
    if (!isRecord(parsed)) return {};
    return {
      pageUrl: typeof parsed.pageUrl === "string" ? parsed.pageUrl : null,
      pageTitle: typeof parsed.pageTitle === "string" ? parsed.pageTitle : null,
      snapshotText: typeof parsed.page === "string" ? parsed.page : null,
    };
  } catch {
    return {};
  }
}

/** Última URL de deploy observada no contexto (evidência, não invenção). */
export function extractDeployUrl(messages: ModelMessage[]): string | null {
  let found: string | null = null;
  for (const m of messages) {
    for (const match of String(m.content).matchAll(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.vercel\.app\b/gi)) {
      found = match[0];
    }
  }
  return found;
}

/**
 * Parada pedida pelo usuário (Fatia E): texto final nomeado, sem
 * termo interno e sem promessa de retomada automática — quem retoma
 * é um pedido novo dele.
 */
export const STOPPED_BY_USER_TEXT =
  "Parei porque você pediu para parar. Nada mais foi executado depois do seu pedido — quando quiser, me peça para continuar que eu retomo a tarefa, sem repetir o pedido.";

export const REDIRECTED_BY_USER_TEXT =
  "Redirecionei a execução para a sua mensagem nova — o passo anterior foi interrompido, nada mais dele foi executado e a tarefa anterior ficou registrada no histórico.";

/** Passo barrado pelo fencing (stop/steer): encerra o loop, sem retry. */
export function fencedToolKind(result: ToolResult): "stopped" | "steer" | null {
  if (result.ok) return null;
  if (result.error === "STOPPED_BY_USER") return "stopped";
  if (result.error === "STEER_REDIRECTED") return "steer";
  return null;
}

export type ChatBuildSkip =
  | { executed: false; reason: "not_build_intent" }
  | { executed: false; reason: "model_not_configured"; notice: string }
  | { executed: false; reason: "build_already_running"; notice: string }
  | { executed: false; reason: "run_state_unavailable"; notice: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * PAUSA DO AGENTE (fonte única): humano no controle — via evento durável
 * (legível por qualquer instância) OU via sessão remota do Computador com
 * controller verificado no CONTROL PLANE DURÁVEL (store/Neon — CAS atômico
 * entre instâncias); fallback local por instância com canal vivo.
 */
export async function isHumanInControl(
  conversationId: string | null | undefined,
  userId: string
): Promise<boolean> {
  if (!conversationId) return false;
  if ((await getComputerController(conversationId)) === "human") return true;
  // TRÊS ESTADOS duráveis: human → pausa; agent → confirmado no store, o
  // agente segue (estado persistido PREVALECE sobre snapshot local);
  // unknown → fail-safe: com canal vivo local, NÃO confirmado = pausa (o
  // agente não age sem saber quem controla); sem máquina real, nada de CDP
  // existe nesta conversa — o estado por eventos decide.
  try {
    const durable = await computerSessions.durableControllerState(conversationId, userId);
    if (durable === "human") return true;
    if (durable === "agent") {
      const session = computerSessions.activeFor(conversationId, userId);
      return session ? session.snapshot().controller === "human" : false;
    }
    return computerSessions.activeFor(conversationId, userId) !== null;
  } catch {
    // Sem control plane: com canal local não é possível confirmar o dono do
    // controle → pausa o agente (fail-safe). Persistência ocupa as rotas da
    // máquina; o fluxo do Chat sem computador segue o evento durável.
    return computerSessions.activeFor(conversationId, userId) !== null;
  }
}

/** Extrai arquivos escritos/gerados de um ToolResult bem-sucedido. */
export function extractBuildFiles(result: ToolResult): Array<{ path: string; size?: number }> {
  if (!result.ok) return [];
  try {
    const parsed = JSON.parse(result.output) as unknown;
    if (!isRecord(parsed)) return [];
    const path = typeof parsed.path === "string" ? parsed.path : null;
    if (!path) return [];
    const size =
      typeof parsed.size === "number"
        ? parsed.size
        : typeof parsed.sizeBytes === "number"
          ? parsed.sizeBytes
          : undefined;
    return size !== undefined ? [{ path, size }] : [{ path }];
  } catch {
    return [];
  }
}

/** Remove explicitNewRequest de proposta do modelo (só harness supersede). */
export function stripExplicitNewRequest(input: string): string {
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && "explicitNewRequest" in parsed) {
      delete parsed.explicitNewRequest;
      return JSON.stringify(parsed);
    }
  } catch {
    /* input não-JSON segue como veio; o parser da tool recusa */
  }
  return input;
}

/**
 * Executa uma tool do fluxo de criação do Chat, isolada no namespace da conversa.
 * Somente tools sandboxadas/locais: nunca gerência de escrita externa de
 * conector (essa passa pelo Write Gate nos runners do chat).
 */
export async function dispatchChatBuildTool(opts: {
  name: string;
  input: string;
  userId: string;
  conversationId: string | null;
  /** Bot dono do computador/cofre; ausente = resolvido pela conversa. */
  botId?: string | null;
  /**
   * Só o passo determinístico do harness (pedido classificado do
   * usuário) pode carregar explicitNewRequest. Proposta do modelo
   * nunca descarta gate sozinha (Fatia C): a flag é removida aqui.
   */
  harnessExplicitNewRequest?: boolean;
  /** Início do fluxo: stop/steer posteriores barram o passo tardio. */
  flowStartedAtMs?: number;
  /** Contador monotônico do loop p/ o passo de computador (PR-2 F9). */
  stepSeq?: number;
}): Promise<ToolResult> {
  const executionId = opts.conversationId || "chat";
  switch (opts.name) {
    case "filesystem":
      return await runFilesystem(opts.input, executionId, opts.userId);
    case "note":
      return runNote(opts.input);
    case "process":
      return await runProcess(opts.input, executionId, opts.userId);
    case "files.export_markdown":
    case "files.export_html":
      return await runExportTool(opts.name, opts.input, executionId, opts.userId);
    case "computer":
      return await runComputerAgentStep({
        userId: opts.userId,
        conversationId: opts.conversationId,
        input: opts.harnessExplicitNewRequest ? opts.input : stripExplicitNewRequest(opts.input),
        tool: opts.name,
        botId: opts.botId,
        flowStartedAtMs: opts.flowStartedAtMs,
        stepSeq: opts.stepSeq,
      });
    case "github":
    case "vercel": {
      // Escritas externas dentro do escopo aprovado: runGithub/runVercel
      // aplicam os gates de escrita existentes (fail-closed) — a pendência
      // volta como GATE_PENDING para aprovação no próprio Chat. O erro nunca
      // derruba o fluxo de criação.
      try {
        return opts.name === "github"
          ? await runGithub(opts.input, opts.userId, executionId)
          : await runVercel(opts.input, opts.userId, executionId);
      } catch (error) {
        return {
          ok: false,
          tool: opts.name,
          input: opts.input,
          error: error instanceof Error ? error.message : "CONNECTOR_TOOL_FAILED",
          durationMs: 0,
        };
      }
    }
    default:
      return {
        ok: false,
        tool: opts.name,
        input: opts.input,
        error: "TOOL_NOT_AVAILABLE_IN_BUILD",
        message:
          "Tool indisponível no fluxo de criação do Chat. Use filesystem/process/exports do sandbox ou proponha a ação de conector fora do fluxo de construção.",
        durationMs: 0,
      };
  }
}

/**
 * Roteamento determinístico (pós-#304): pedido claro de navegador com URL
 * executa o navigate SEM depender do modelo propor a tool — no reteste o
 * modelo respondeu vazio duas vezes e nada executou. Só URL pública
 * explícita no pedido; o resto continua com o modelo.
 */
export function extractBrowserRequestUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (!match) return null;
  const url = match[0].replace(/[).,;:!?]+$/, "");
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Saída da tool "computer" é JSON interno para o modelo (status/pageUrl/
 * pageTitle/detail/page). Na tela ela NUNCA aparece crua — na prova da
 * Kiwify (2026-12-18) o fallback do fluxo entregou o JSON com ACTION_OK
 * como se fosse a resposta do bot. Aqui o mesmo dado vira frase PT-BR com
 * a evidência real (URL/título/detalhe observados), sem inventar nada.
 */
export function humanizeComputerToolOutput(output: string): string {
  let parsed: Record<string, unknown> | null = null;
  try {
    const value = JSON.parse(output) as unknown;
    if (isRecord(value)) parsed = value;
  } catch {
    parsed = null;
  }
  if (!parsed) return "Executei a ação no navegador.";
  const pageUrl = typeof parsed.pageUrl === "string" && parsed.pageUrl ? parsed.pageUrl : null;
  const pageTitle =
    typeof parsed.pageTitle === "string" && parsed.pageTitle.trim() ? parsed.pageTitle.trim() : null;
  const detail = typeof parsed.detail === "string" && parsed.detail.trim() ? parsed.detail.trim() : null;
  if (parsed.status === "WAITING_HUMAN_CHALLENGE" || parsed.status === "WAITING_HUMAN_CONFIRMATION") {
    const detailText = typeof parsed.detail === "string" && parsed.detail.trim() ? parsed.detail.trim() : null;
    return (
      (detailText ?? "Parei esperando você no navegador.") +
      " Assuma o navegador, resolva e devolva o controle que eu retomo o objetivo daqui."
    );
  }
  if (parsed.status === "WAITING_HUMAN_LOGIN") {
    // Plataforma pelo nome (gatePlatformLabel: "da Kiwify"), nunca
    // hostname pelado (dashboard.*.kiwify.*) nem URL de challenge.
    let host: string | null = null;
    try { host = pageUrl ? new URL(pageUrl).hostname.replace(/^www\./, "") : null; } catch { host = null; }
    const platform = gatePlatformLabel(host);
    const where = platform ? loginPlatformPhrase(platform) : host ? ` em ${host}` : "";
    const manual = parsed.manualLogin === true || isAutomatedLoginForbiddenHost(pageUrl);
    if (manual) {
      const fell = parsed.sessionLost === true;
      return (
        (fell
          ? `A sessão do navegador caiu antes de abrir o login${where}. `
          : `Parei numa tela de login${where}. `) +
        "Login manual direto no navegador, sem guardar nem automatizar nada: " +
        "use o card de login manual nomeado nesta conversa, assuma o navegador pelo card ao lado, " +
        "entre você mesmo e devolva o controle que eu continuo a tarefa daqui."
      );
    }
    return (
      `Parei numa tela de login${where}. ` +
      "Use o card seguro nesta conversa para guardar o login (email/senha ou email/código); " +
      "depois eu continuo a tarefa daqui, sem você precisar repetir o pedido."
    );
  }
  if (parsed.pageBlank === true) {
    return "O navegador está aberto, mas nenhuma página foi carregada ainda — me diga qual site abrir.";
  }
  // URL curta na tela (host + caminho curto): URL crua longa estourava o
  // painel/timeline (bateria 3). Evidência completa fica no checkpoint.
  let shortUrl: string | null = null;
  try {
    if (pageUrl) {
      const u = new URL(pageUrl);
      const path = u.pathname.length > 32 ? `${u.pathname.slice(0, 32)}…` : u.pathname;
      shortUrl = `${u.hostname.replace(/^www\./, "")}${path === "/" ? "" : path}`;
    }
  } catch { shortUrl = null; }
  const where = pageTitle
    ? `“${pageTitle}”${shortUrl ? ` (${shortUrl})` : ""}`
    : shortUrl;
  const base = where
    ? `Executei no navegador e a página atual é ${where}.`
    : "Executei a ação no navegador.";
  // detail já é frase do executor (ex.: clicou em "Entrar"); login assistido
  // traz a continuação. Não repetir se já estiver contido na base.
  return detail && !base.includes(detail) ? `${base} ${detail}` : base;
}

/**
 * O modelo às vezes ecoa o JSON interno da tool na resposta final. Se o
 * texto carrega o status interno, o trecho cru sai; sobrando só o eco, a
 * resposta é a frase humanizada do resultado real.
 */
export function scrubRawComputerJson(text: string, fallback: string): string {
  const internalDump =
    /ACTION_OK|WAITING_HUMAN_(LOGIN|CHALLENGE|CONFIRMATION)|WAITING_LOGIN|MANUAL_LOGIN|GATE_PENDING/.test(
      text
    ) ||
    // Dump de leitura de tela ecoado (inclusive truncado, sem fechar):
    // {"title":...,"text":...,"elements":[{...,"href":...}],...}
    /[{[][^]*"(?:elements|href|screenshot|snapshot|snapshotText|pageUrl|pageTitle)"\s*:/.test(text) ||
    /^\s*\{[^]*"(?:title|text|name|value)"\s*:/.test(text);
  if (!internalDump) return text;
  const cleaned = text
    .replace(/\{[^{}]*"(?:ACTION_OK|WAITING_HUMAN_(?:LOGIN|CHALLENGE|CONFIRMATION))"[^{}]*\}/g, " ")
    .replace(/\b(?:ACTION_OK|WAITING_HUMAN_(?:LOGIN|CHALLENGE|CONFIRMATION)|WAITING_LOGIN|MANUAL_LOGIN|GATE_PENDING)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Sobrou JSON/chave interna: a frase humanizada do resultado real
  // vence o eco — dump truncado nunca vai cru para a tela.
  if (/[{[]|"(?:elements|href|screenshot|snapshot|title|text|name|value)"\s*:/.test(cleaned)) {
    return fallback;
  }
  return cleaned.length >= 24 ? cleaned : fallback;
}

/**
 * Um passo do loop de modelo com contingência DE VERDADE por passo
 * (bateria #349: a rota primária morreu e o loop só repetia a mesma
 * rota — retry no mesmo provedor, nunca chegava à Groq). Primária →
 * cadeia ordenada de pickFallbackConfigs via attemptWithModelFallback
 * (candidato morto avança; 401/402/403 condena base+chave e pula
 * irmão). `usedConfig` é a config que respondeu: o loop a adota nos
 * passos seguintes em vez de bater na rota morta a cada passo.
 * Dependências injetáveis para teste sem rede.
 */
export type BuildStepModelAttempt = ModelAttemptResult<ModelStepResult> & {
  usedConfig: ModelConfig | null;
};

export async function attemptBuildStepModel(opts: {
  config: ModelConfig;
  messages: ModelMessage[];
  /** Preferência de contingência automática; ausência = ligada (default do produto). */
  autoFallback?: boolean;
  complete?: (
    config: ModelConfig,
    messages: ModelMessage[]
  ) => Promise<ModelStepResult>;
  fallbackConfigs?: (primary: ModelConfig) => ModelConfig[];
  /** Vazio sem tool = falha da rota: avança p/ contingência (loop browser). */
  emptyIsFailure?: boolean;
}): Promise<BuildStepModelAttempt> {
  const rawComplete = opts.complete ?? chatCompletion;
  const complete = async (config: ModelConfig, messages: ModelMessage[]) => {
    const value = await rawComplete(config, messages);
    if (opts.emptyIsFailure && !value.toolProposal && !value.content?.trim()) {
      const error = new Error("EMPTY_MODEL_STEP: modelo devolveu passo vazio sem ferramenta") as Error & {
        code?: string;
      };
      error.code = "EMPTY_MODEL_STEP";
      throw error;
    }
    return value;
  };
  const fallbacks =
    opts.autoFallback === false
      ? []
      : (opts.fallbackConfigs ?? pickFallbackConfigs)(opts.config);
  const attempt = await attemptWithModelFallback<ModelStepResult>({
    primary: () => complete(opts.config, opts.messages),
    primaryConfig: opts.config,
    fallbacks: fallbacks.map((config) => ({
      config,
      run: () => complete(config, opts.messages),
    })),
    shouldFallback: (err) =>
      shouldAttemptModelFallback(err) ||
      (err as { code?: string } | null)?.code === "EMPTY_MODEL_STEP" ||
      /tool choice is none|called a tool/i.test(
        err instanceof Error ? err.message : String(err ?? "")
      ),
    isAbort: (err) => err instanceof Error && err.name === "AbortError",
    onFallback: (_err, index) => {
      console.warn(
        "[buildRunner] rota do passo falhou; contingência para",
        fallbacks[index]?.model
      );
    },
  });
  return {
    ...attempt,
    usedConfig: attempt.ok
      ? attempt.usedFallback && attempt.fallbackIndex !== null
        ? (fallbacks[attempt.fallbackIndex] ?? opts.config)
        : opts.config
      : null,
  };
}

function stepDetail(result: ToolResult): string {
  if (result.ok) {
    // Detalhe de etapa é exibido (eventos/painel): computer vai humanizado.
    if (result.tool === "computer") return humanizeComputerToolOutput(result.output || "").slice(0, 200);
    return (result.output || "(ok)").slice(0, 200);
  }
  const message = (result as { message?: string }).message;
  // Detalhe de etapa vai para a tela: nunca código cru (SESSION_*,
  // timeout do Playwright) — linguagem clara com recuperação.
  return (
    plainComputerError(`${result.error}${message ? ` — ${message}` : ""}`) ??
    "o passo falhou — vou tentar outro caminho"
  ).slice(0, 200);
}

/**
 * Fluxo de criação do Chat: executa etapas de desenvolvimento de forma
 * autônoma e devolve progresso/resultado para ser apresentado na conversa.
 */
export async function runChatBuildFlow(opts: {
  userId: string;
  conversationId: string | null;
  userText: string;
  /** Plano aprovado (gate build_plan): injetado no prompt para execução fiel. */
  planText?: string | null;
  history: Array<{ role: string; content: string }>;
  modelConfig: ModelConfig | null;
  connectorBlock?: string;
  onStep?: (step: BuildStep) => void | Promise<void>;
  /** Checkpoint de retomada (execução durável kind "chat_build"). */
  initialState?: PersistedChatBuildState | null;
  /** Orçamento de tempo desta fatia (worker usa o restante do seu budget). */
  budgetMs?: number;
  /** Teto de iterações desta fatia (default: CHAT_BUILD_MAX_ITERATIONS). */
  maxIterations?: number;
  /** Heartbeat cooperativo: renova o lease do job durável a cada passo. */
  onHeartbeat?: () => unknown;
  /** "browser" = handoff do navegador (prompt próprio, sem fluxo de criação). */
  mode?: "creation" | "browser";
  /** URL alvo resolvida pelo detector (site nomeado sem URL no texto). */
  targetUrl?: string | null;
  /** Bot dono do computador; ausente = resolvido pela conversa na tool. */
  botId?: string | null;
  /** Retomada pós-login/takeover: ler a tela viva em vez de re-navegar. */
  resumeLivePage?: boolean;
  /**
   * Contingência automática de modelo por passo do loop (preferência
   * do usuário quando o chamador a conhece; ausência = ligada, o
   * default do produto — igual à rota do chat).
   */
  autoModelFallback?: boolean;
}): Promise<ChatBuildResult | ChatBuildSkip> {
  const startedAt = Date.now();
  let deadlineMs = opts.budgetMs ?? CHAT_BUILD_MAX_DURATION_MS;
  const sliceStartIterations = opts.initialState?.iterations ?? 0;
  let lastProgressFingerprint = "";
  let sameScreenSteps = 0;
  const maxIterations = opts.maxIterations ?? CHAT_BUILD_MAX_ITERATIONS;
  const steps: BuildStep[] = [];
  const files: Array<{ path: string; size?: number }> = [...(opts.initialState?.files ?? [])];
  const toolContextMessages: ModelMessage[] = [...(opts.initialState?.toolContextMessages ?? [])];

  const browserMode = opts.mode === "browser";
  // P2: estado vivo real no início do fluxo (página/controle/sessão/hora).
  // Sem conversa ou com a fonte falhando, o bloco declara o que se sabe —
  // nunca inventa página nem afirma ligado/desligado por chute.
  const liveBrowserState = opts.conversationId
    ? await (opts.botId
        ? computerSessions.durableViewForBot(opts.userId, opts.botId)
        : computerSessions.durableView(opts.conversationId, opts.userId)
      ).catch(() => null)
    : { status: "offline", sessionId: null, controller: "agent" as const };
  const liveStateBlock = buildLiveStateBlock(liveBrowserState);
  const systemPrompt = browserMode
    ? buildBrowserAgentSystemPrompt(liveStateBlock, opts.connectorBlock)
    : buildChatBuildSystemPrompt({
        connectorBlock: opts.connectorBlock ?? "",
        conversationId: opts.conversationId,
        liveStateBlock,
      });

  // Fronteira pós-stop: primeiro turno depois da parada não herda o
  // contexto anterior (retomada explícita pós-login preserva).
  const historyAfterBoundary = opts.resumeLivePage
    ? opts.history
    : cutHistoryAfterStopBoundary(
        opts.history.map((m) => ({
          role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
          content: m.content,
        }))
      );
  const historyMessages: ModelMessage[] = historyAfterBoundary
    .slice(-6)
    .map((m) => ({
      role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
      content: m.content,
    }))
    // Pedido atual já entra como semente (por último): duplicado no
    // histórico ele competia com o objetivo antigo parado.
    .filter(
      (m, idx, arr) =>
        !(idx === arr.length - 1 && m.role === "user" && m.content === opts.userText)
    );

  // Semente de contexto durável: o pedido original do usuário e o plano
  // aprovado (gate build_plan) são injetados no prompt em TODAS as fatias
  // (inclusive retomadas de checkpoint), garantindo que o agente nunca comece
  // a execução sem o contexto da solicitação nem sem o plano a cumprir.
  const seedMessages: ModelMessage[] = [];
  if (opts.userText) {
    seedMessages.push({ role: "user", content: opts.userText });
  }
  if (opts.planText) {
    seedMessages.push({
      role: "user",
      content:
        "PLANO APROVADO PELO USUÁRIO — execute este plano fielmente, etapa a etapa:\n" +
        opts.planText,
    });
  }

  let finalText = "";
  let iterations = opts.initialState?.iterations ?? 0;
  // stepSeq do passo de computador (PR-2 F9): contador monotônico
  // deste turno/objetivo. A base por início do fluxo separa turnos
  // novos no mesmo run (passo igual em turno novo executa, não volta
  // resultado velho); entre fatias, o continuationState carrega o
  // próximo valor e a sequência nunca reusa identidade concluída.
  let nextComputerStepSeqValue =
    opts.initialState?.computerStepSeq ?? startedAt * 1000;
  const nextComputerStepSeq = () => nextComputerStepSeqValue++;
  let pausedForHuman = false;
  let waitingGate: { gateId: string; provider: string; capability: string } | null = null;
  let nudgedEmptyResponse = false;
  let emptyModelRetryUsed = false;
  /** Último erro nomeado de ferramenta (desfecho nomeia ele, não o sintoma). */
  let lastNamedToolFailure: string | null = null;
  let modelFailed = false;
  let modelRetriesUsed = 0;
  // Máquina de estados do loop (browser): parada dura em login/humano,
  // DoD verificável e recuperação com limite — garantidos por código.
  let loopState: AgentLoopState = opts.resumeLivePage ? "retomando" : "executando";
  let waitingLogin = false;
  let waitingHuman = false;
  let blockedReason: string | null = null;
  let loopNudges = 0;
  const failureCounts = new Map<string, number>();
  const loopEvidence: LoopEvidence = { successfulSteps: 0 };
  let lastComputerOutput: string | null = null;
  const absorbEvidence = (output: string) => {
    const ev = evidenceFromComputerOutput(output);
    if (ev.pageUrl) loopEvidence.pageUrl = ev.pageUrl;
    if (ev.pageTitle) loopEvidence.pageTitle = ev.pageTitle;
    if (ev.snapshotText) loopEvidence.snapshotText = ev.snapshotText;
  };
  // F7: verificação do gerado — até 2 voltas de correção com o modelo.
  let verifyRounds = 0;
  let lastVerifyReport: VerifyReport | null = null;

  if (opts.conversationId && !tryAcquireConversationBuild(opts.conversationId)) {
    return {
      executed: false,
      reason: "build_already_running",
      notice:
        "AVISO DO SISTEMA: já existe um fluxo de criação em andamento nesta conversa — aguarde a conclusão antes de iniciar outro.",
    } as ChatBuildSkip;
  }

  // Stop do heartbeat do dono: declarado fora do try para o finally
  // limpar em qualquer saída (retorno antecipado inclusive).
  let stopOwnershipHeartbeat: (() => void) | null = null;
  try {
  // F2: sandbox em memória não sobrevive à troca de instância serverless —
  // restaura os arquivos entregues (artifacts) antes de criar/continuar,
  // para "corrija este sistema" e retomadas de gate acharem o código.
  if (!browserMode && opts.conversationId) {
    await restoreChatBuildArtifacts({ userId: opts.userId, conversationId: opts.conversationId }).catch(() => null);
  }
  if (opts.conversationId) {
    // Parada dura: intervenção de login pendente não pode ser apagada
    // por um "working" de turno novo — o gate é lido por identidade
    // (Fatia B). Com pendência, o passo determinístico retorna
    // WAITING_HUMAN_LOGIN sem executar e o loop para esperando login.
    // Erro de leitura de estado = bloqueio nomeado (falha fechada):
    // nunca seguir fingindo que não há espera.
    let pendingLogin: Awaited<ReturnType<typeof getPendingLoginIntervention>> = null;
    if (browserMode) {
      try {
        pendingLogin = await getPendingLoginIntervention(opts.conversationId, {
          botId: opts.botId ?? null,
          userId: opts.userId,
        });
      } catch {
        return {
          executed: false,
          reason: "run_state_unavailable",
          notice:
            "Não consegui ler o estado da espera de login agora — nenhuma ação executada; tente de novo em instantes.",
        } as ChatBuildSkip;
      }
    }
    if (!pendingLogin) {
      await emitComputerState(opts.conversationId, "working", browserMode ? "trabalhando no navegador" : "fluxo de criação iniciado");
    }
  }

  const loopConversationId = opts.conversationId;

  // STOP do usuário (Fatia E): conferido no topo de cada iteração e
  // imediatamente antes de cada dispatch — parar no servidor encerra
  // ESTE fluxo sem executar a próxima ferramenta. O corte é o início
  // do fluxo: stop de execução anterior não barra pedido novo. No
  // modo navegador, não conseguir ler o estado é falha fechada
  // (bloqueio nomeado, nenhuma ação); na criação, sem missão de
  // navegador, leitura indisponível não inventa parada.
  let stoppedByUser = false;
  // F2: identidade do run DESTE fluxo, capturada no primeiro passo de
  // navegador; desfecho/observação/takeover só escrevem nela.
  let runIdentity: RunIdentity | null = null;
  // Heartbeat do dono durante o loop (PR-2): chamada longa ao modelo
  // entre passos não deixa o lease vencer nem o run virar órfão.
  // Começa quando o run deste fluxo é conhecido; stop no finally.
  const captureRunIdentity = async () => {
    if (runIdentity || !loopConversationId) return;
    const active = await getRunStore().findActiveRunForConversation(loopConversationId).catch(() => null);
    if (active) {
      runIdentity = { runId: active.id, epoch: active.epoch };
      stopOwnershipHeartbeat = startRunOwnershipHeartbeat(
        getRunStore(),
        active.id,
        getProcessWorkerId()
      );
    }
  };
  let redirectedByUser = false;
  const checkStoppedByUser = async (): Promise<boolean> => {
    if (stoppedByUser) return true;
    if (!loopConversationId || blockedReason) return false;
    try {
      stoppedByUser = await conversationStoppedAfter(loopConversationId, startedAt);
    } catch {
      if (browserMode) {
        blockedReason =
          "não consegui confirmar se você pediu para parar — parei por segurança antes de executar qualquer ação";
        loopState = "bloqueado_nomeado";
      }
    }
    return stoppedByUser;
  };

  // Passo determinístico inicial (modo navegador + URL explícita): a
  // execução acontece de verdade e o resultado (URL/título reais) entra
  // no contexto do modelo para ele responder com evidência.
  let deterministicDetail: string | null = null;
  let deterministicTitle: string | null = null;
  if (browserMode && loopConversationId) {
    const targetUrl = opts.targetUrl ?? extractBrowserRequestUrl(opts.userText) ?? null;
    if (!(await checkStoppedByUser()) && !(await isHumanInControl(loopConversationId, opts.userId))) {
      // Com URL: navega. SEM URL (pedido do balão sobre a página já
      // aberta, ex.: "me diga o título exato desta página"): lê a
      // página atual com "inspect", sem navegar e sem exigir URL —
      // antes o modelo tentava navigate sem URL/about:blank, caía em
      // INVALID_INPUT e pedia a URL que já estava na tela.
      // Pedido novo do usuário supersede o run anterior em TODO passo
      // determinístico inicial — com URL (navigate) ou sem URL (read
      // da página aberta): sem a flag no read, o passo reusava o run
      // velho (objetivo antigo) e o stop nomeava a tarefa errada.
      // Retomada pós-login (resumeLivePage) NÃO é pedido novo: o run
      // da espera continua sendo o vigente.
      const input = JSON.stringify(
        targetUrl && !opts.resumeLivePage
          ? {
              kind: "navigate",
              url: targetUrl,
              explicitNewRequest: true,
              objective: opts.userText.slice(0, 200),
              currentStep: "abrir a URL pedida e ler a tela",
              nextAction: "executar o objetivo a partir do snapshot da tela",
            }
          : {
              kind: "read",
              ...(opts.resumeLivePage ? {} : { explicitNewRequest: true }),
              objective: opts.userText.slice(0, 200),
              currentStep: opts.resumeLivePage
                ? "retomando: ler a tela viva após login/devolução"
                : "ler a página atual aberta",
              nextAction: "executar o objetivo a partir do snapshot da tela",
            }
      );
      let result = await dispatchChatBuildTool({
        name: "computer",
        input,
        userId: opts.userId,
        conversationId: loopConversationId,
        botId: opts.botId,
        flowStartedAtMs: startedAt,
        harnessExplicitNewRequest: !opts.resumeLivePage,
        stepSeq: nextComputerStepSeq(),
      });
      await captureRunIdentity();
      const stepResult: BuildStep = { tool: "computer", ok: result.ok, detail: stepDetail(result) };
      steps.push(stepResult);
      await opts.onStep?.(stepResult);
      const deterministicFence = fencedToolKind(result);
      if (deterministicFence === "stopped") stoppedByUser = true;
      if (deterministicFence === "steer") redirectedByUser = true;
      deterministicDetail = result.ok ? result.output || stepResult.detail : null;
      if (result.ok && result.output) {
        try {
          const parsed = JSON.parse(result.output) as { pageTitle?: unknown };
          deterministicTitle =
            typeof parsed.pageTitle === "string" && parsed.pageTitle.trim()
              ? parsed.pageTitle.trim()
              : null;
        } catch {
          deterministicTitle = null;
        }
      }
      if (result.ok) {
        absorbEvidence(result.output || "");
        lastComputerOutput = result.output || null;
        loopEvidence.successfulSteps = (loopEvidence.successfulSteps ?? 0) + 1;
        const status = parseComputerToolStatus(result.output || "");
        if (status === "WAITING_HUMAN_LOGIN") {
          waitingLogin = true;
          loopEvidence.gateOpened = true;
          loopState = "esperando_login";
        } else if (status === "WAITING_HUMAN_CHALLENGE" || status === "WAITING_HUMAN_CONFIRMATION") {
          waitingHuman = true;
          loopState = "esperando_humano";
        }
      }
      // Clique determinístico até a tela de login (máx. 2 entradas:
      // home → "Entrar" → "Já tenho conta"): o gate/card seguro só
      // dispara NA tela de login; esperar o modelo escolher o clique
      // esgotava o orçamento na home (bateria 2026-12-19).
      for (let entryClick = 0; entryClick < 2 && result.ok && !waitingLogin && !waitingHuman && !stoppedByUser && !redirectedByUser; entryClick++) {
        if (await checkStoppedByUser()) break;
        const label = findLoginEntryLabel(loopEvidence.snapshotText, opts.userText);
        if (!label) break;
        const clickResult = await dispatchChatBuildTool({
          name: "computer",
          input: JSON.stringify({
            kind: "click",
            label,
            objective: opts.userText.slice(0, 200),
            currentStep: `clicar em "${label}" para chegar à tela de login`,
            nextAction: "parar no card seguro ou continuar o objetivo após o login",
          }),
          userId: opts.userId,
          conversationId: loopConversationId,
          botId: opts.botId,
          flowStartedAtMs: startedAt,
          stepSeq: nextComputerStepSeq(),
        });
        await captureRunIdentity();
        const clickStep: BuildStep = { tool: "computer", ok: clickResult.ok, detail: stepDetail(clickResult) };
        steps.push(clickStep);
        await opts.onStep?.(clickStep);
        const clickFence = fencedToolKind(clickResult);
        if (clickFence === "stopped") stoppedByUser = true;
        if (clickFence === "steer") redirectedByUser = true;
        result = clickResult;
        if (!clickResult.ok) break;
        deterministicDetail = clickResult.output || clickStep.detail;
        absorbEvidence(clickResult.output || "");
        lastComputerOutput = clickResult.output || null;
        loopEvidence.successfulSteps = (loopEvidence.successfulSteps ?? 0) + 1;
        const clickStatus = parseComputerToolStatus(clickResult.output || "");
        if (clickStatus === "WAITING_HUMAN_LOGIN") {
          waitingLogin = true;
          loopEvidence.gateOpened = true;
          loopState = "esperando_login";
        } else if (clickStatus === "WAITING_HUMAN_CHALLENGE" || clickStatus === "WAITING_HUMAN_CONFIRMATION") {
          waitingHuman = true;
          loopState = "esperando_humano";
        }
      }
      // Falha determinística passa pela MESMA classificação das tools
      // do modelo (fluxo completo 2026-12-28): limite/ocupado bloqueia
      // nomeando a causa, sem depender do modelo propor de novo nem
      // virar "resposta vazia" no desfecho.
      if (!result.ok && !stoppedByUser && !redirectedByUser) {
        const message = (result as { message?: string }).message;
        lastNamedToolFailure = message?.trim() || result.error;
        const recovery = classifyRecovery({
          error: result.error,
          message,
          snapshotText: loopEvidence.snapshotText,
          pageUrl: loopEvidence.pageUrl,
          pageTitle: loopEvidence.pageTitle,
          repeatCount: 1,
          maxRepeats: 3,
        });
        if (recovery.action === "blocked") {
          blockedReason = recovery.reason;
          loopState = "bloqueado_nomeado";
        } else if (recovery.action === "waiting_human") {
          waitingHuman = true;
          loopState = "esperando_humano";
        }
      }
      toolContextMessages.push({
        role: "user",
        content: result.ok
          ? `Tool computer result (${targetUrl && !opts.resumeLivePage ? "navegação já executada, tela lida no snapshot" : "página atual já lida, sem navegar"}): ${result.output || "(ok)"}. O objetivo continua aberto até o critério ser verificado na tela: execute o próximo passo com a tool "computer" usando os elementos numerados do snapshot (se houver botão de login e o objetivo exigir conta, clique nele). Só responda em texto quando o resultado estiver observado na tela. Nunca anuncie o próximo passo sem executar, nunca peça uma URL que já está aberta.`
          : `Tool computer error: ${result.error}${(result as { message?: string }).message ? ` — ${(result as { message?: string }).message}` : ""}. Tente uma alternativa (reler a tela, outro elemento) antes de desistir; só declare bloqueio se não houver caminho.`,
      });
    }
  }

  const loopModelConfig = opts.modelConfig;
  // Config que de fato respondeu por último: contingência que salvou
  // um passo vira a ativa, sem bater na rota morta a cada passo.
  let activeModelConfig = loopModelConfig;
  while (
    loopModelConfig &&
    iterations - sliceStartIterations < maxIterations &&
    !waitingLogin &&
    !waitingHuman &&
    !blockedReason &&
    !stoppedByUser &&
    !redirectedByUser
  ) {
    if (Date.now() - startedAt > deadlineMs) break;
    // Topo da iteração: stop pedido durante o passo anterior encerra
    // aqui, antes de chamar o modelo ou qualquer ferramenta.
    if (await checkStoppedByUser()) break;
    await opts.onHeartbeat?.();
    if (loopConversationId && (await isHumanInControl(loopConversationId, opts.userId))) {
      pausedForHuman = true;
      await emitComputerState(
        loopConversationId,
        "human_control",
        "usuário assumiu o controle; agente pausado na fronteira de passo"
      );
      break;
    }
    iterations++;

    let step: ModelStepResult | null = null;
    // Histórico primeiro, objetivo atual (semente) depois: antes a
    // semente vinha antes do histórico e o turno antigo parado era a
    // última palavra antes dos resultados de ferramenta.
    const modelMessages = [
      { role: "system" as const, content: systemPrompt },
      ...historyMessages,
      ...seedMessages,
      ...toolContextMessages,
    ];
    // Contingência POR PASSO (attemptWithModelFallback +
    // pickFallbackConfigs): rota primária morta (chave/saldo/modelo)
    // avança para a próxima rota neste passo, em vez de repetir a
    // mesma rota e morrer no provedor (bateria #349).
    const stepConfig =
      browserMode && steps.length >= 1 && activeModelConfig
        ? chooseCheapStepModel(activeModelConfig)
        : activeModelConfig;
    const attempt = stepConfig
      ? await attemptBuildStepModel({
          config: stepConfig,
          messages: modelMessages,
          autoFallback: opts.autoModelFallback,
        })
      : null;
    if (attempt?.ok) {
      step = attempt.value;
      if (attempt.usedConfig) activeModelConfig = attempt.usedConfig;
    } else if (attempt) {
      const error = attempt.error;
      const rawMessage = error instanceof Error ? error.message : "desconhecida";
      // Ferramenta é pedida em texto (sem tools nativas): modelo menor às
      // vezes emite chamada nativa e o provedor rejeita ("Tool choice is
      // none, but model called a tool" — bateria 3, Wikipedia). Recupera
      // sozinho: 1 retry pedindo JSON puro no texto. Sem contingência
      // tentada, falha transitória também ganha o retry com backoff;
      // com a cadeia esgotada, repetir as mesmas rotas mortas não ajuda.
      const toolChoiceFailure = /tool choice is none|called a tool/i.test(rawMessage);
      const retryable =
        toolChoiceFailure ||
        (!attempt.fallbackAttempted && classifyModelError(error, {}).retryable);
      if (modelRetriesUsed < 3 && retryable && activeModelConfig) {
        modelRetriesUsed++;
        console.error("[buildRunner] model step failed, retrying", rawMessage);
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const retry = await attemptBuildStepModel({
          config: activeModelConfig,
          messages: [
            ...modelMessages,
            {
              role: "user" as const,
              content:
                "Responda somente com JSON puro no texto (sem chamada nativa de ferramenta) ou com o texto final, a partir da tela já lida.",
            },
          ],
          autoFallback: opts.autoModelFallback,
        });
        if (retry.ok) {
          step = retry.value;
          if (retry.usedConfig) activeModelConfig = retry.usedConfig;
        } else {
          console.error(
            "[buildRunner] model retry failed",
            retry.error instanceof Error ? retry.error.message : retry.error
          );
        }
      }
      if (!step) {
        modelFailed = true;
        if (opts.conversationId) {
          await emitComputerState(
            opts.conversationId,
            "error",
            "o modelo não respondeu neste passo — segui com a página que já tinha aberto"
          );
        }
        if (deterministicDetail) break;
        return {
          executed: false,
          reason: "model_not_configured",
          notice: "O modelo não respondeu agora. Tente de novo em instantes — seu pedido ficou registrado.",
        } as ChatBuildSkip;
      }
    }
    if (!step) break;

    // Stop pedido DURANTE a chamada ao modelo: nem a resposta final
    // nem a ferramenta proposta são aproveitadas.
    if (await checkStoppedByUser()) break;

    // Vazio sem tool no loop browser = falha da rota (fluxo completo
    // 2026-12-28): retry no modelo PRINCIPAL (não no barato do passo)
    // e, persistindo vazio, a cadeia de contingência — vazio nunca é
    // "sucesso" que mascara o erro real da ferramenta.
    if (
      browserMode &&
      !step.toolProposal &&
      !step.content?.trim() &&
      !emptyModelRetryUsed &&
      activeModelConfig
    ) {
      emptyModelRetryUsed = true;
      const retry = await attemptBuildStepModel({
        config: activeModelConfig,
        messages: [
          ...modelMessages,
          {
            role: "user" as const,
            content:
              "Sua saída anterior veio vazia. Execute agora o próximo passo com a tool \"computer\" (JSON puro) a partir da tela já lida, ou declare o bloqueio concreto que encontrou.",
          },
        ],
        autoFallback: opts.autoModelFallback,
        emptyIsFailure: true,
      }).catch(() => null);
      if (retry?.ok) {
        step = retry.value;
        if (retry.usedConfig) activeModelConfig = retry.usedConfig;
      }
      if (await checkStoppedByUser()) break;
    }

    if (!step.toolProposal) {
      // Resposta vazia sem tool (modelo mudo): uma segunda chance com
      // empurrão explícito antes de declarar falha — era o fim silencioso
      // do pedido do balão ("Não foi possível iniciar a criação agora").
      if (steps.length === 0 && !nudgedEmptyResponse && (!step.content?.trim() || browserMode)) {
        nudgedEmptyResponse = true;
        toolContextMessages.push({
          role: "user",
          content: browserMode
            ? "Você não propôs nenhuma ação. Execute o pedido agora com a tool \"computer\" (JSON puro), ou responda em texto por que não consegue."
            : "Você não propôs nenhuma ação. Proponha a próxima tool (JSON puro) ou responda o resultado final em texto.",
        });
        continue;
      }
      // F7: antes de aceitar o resultado final, verificar o código gerado
      // (sintaxe/referências, sem executar). Problema encontrado volta ao
      // modelo para corrigir no mesmo fluxo, até 2 voltas; o que restar é
      // declarado na entrega, nunca escondido.
      if (!browserMode && opts.conversationId && files.length > 0 && verifyRounds < 2) {
        const generated = await readChatBuildSandboxFiles({
          userId: opts.userId,
          conversationId: opts.conversationId,
        });
        if (generated.length > 0) {
          lastVerifyReport = verifyGeneratedFiles(generated);
          if (lastVerifyReport.failures.length > 0) {
            verifyRounds++;
            toolContextMessages.push({
              role: "user",
              content:
                "VERIFICAÇÃO DO CÓDIGO GERADO encontrou problema(s) real(is): " +
                lastVerifyReport.failures.map((f) => `${f.path}: ${f.problem}`).join("; ") +
                ". Corrija os arquivos com a tool filesystem antes de entregar o resultado final. Não declare sucesso com problema aberto.",
            });
            continue;
          }
        }
      }
      // LOOP GARANTIDO POR CÓDIGO (browser): texto sem ferramenta NÃO
      // encerra objetivo aberto. O avaliador DoD decide com evidência
      // observada; anunciar "próximo passo" força executar; insistências
      // esgotadas viram bloqueio nomeado, nunca conclusão fingida.
      if (browserMode) {
        loopEvidence.files = files.length;
        loopEvidence.artifacts = 0;
        const evaluation = evaluateBrowserObjective({
          objective: opts.userText,
          finalText: step.content ?? "",
          evidence: loopEvidence,
          nudges: loopNudges,
          maxNudges: 3,
          lastToolFailure: lastNamedToolFailure,
        });
        if (evaluation.decision === "continue") {
          loopNudges++;
          loopState = "executando";
          toolContextMessages.push({
            role: "user",
            content: loopContinueInstruction(evaluation),
          });
          continue;
        }
        if (evaluation.decision === "waiting_login") {
          waitingLogin = true;
          loopState = "esperando_login";
          break;
        }
        if (evaluation.decision === "blocked") {
          blockedReason = evaluation.reason;
          loopState = "bloqueado_nomeado";
          finalText =
            `Travei aqui e vou nomear o bloqueio em vez de fingir conclusão: ${evaluation.reason}` +
            (loopEvidence.pageUrl ? ` Última página observada: ${shortUrlForDisplay(loopEvidence.pageUrl)}. ` : "") +
            " O objetivo ficou salvo — assuma o navegador ou me peça para continuar que eu retomo daqui.";
          break;
        }
        loopState = "concluido_evidencia";
      }
      finalText = step.content;
      break;
    }

    // CORRIDA NO STOP: re-checagem imediatamente antes do dispatch.
    if (await checkStoppedByUser()) break;

    // CORRIDA NA PAUSA: re-checagem imediatamente antes de executar a tool.
    // Se o usuário assumir o controle DURANTE a chamada ao modelo, a tool
    // proposta NÃO é executada — exclusividade agente × humano é obrigatória.
    if (loopConversationId && (await isHumanInControl(loopConversationId, opts.userId))) {
      pausedForHuman = true;
      await emitComputerState(
        loopConversationId,
        "human_control",
        "usuário assumiu o controle durante o passo; tool proposta não executada"
      );
      break;
    }

    // Eventos REAIS em tempo real e EM ORDEM: action antes da execução e
    // observation depois — awaited para que o seq monotônico preserve a ordem
    // action → observation da MESMA etapa (best-effort: falha não quebra o fluxo).
    if (opts.conversationId) {
      try {
        await emitAction({
          conversationId: opts.conversationId,
          tool: step.toolProposal.name,
          inputSummary: step.toolProposal.input.slice(0, 200),
          source: "chat_build",
        });
      } catch {
        /* event log é best-effort */
      }
    }

    const result = await dispatchChatBuildTool({
      name: step.toolProposal.name,
      input: step.toolProposal.input,
      userId: opts.userId,
      conversationId: opts.conversationId,
      botId: opts.botId,
      flowStartedAtMs: startedAt,
      // Só o passo de computador consome o contador (dispatch ignora
      // nas outras tools); cada proposta nova é um passo novo.
      stepSeq:
        step.toolProposal.name === "computer" ? nextComputerStepSeq() : undefined,
    });
    if (step.toolProposal.name === "computer") await captureRunIdentity();

    if (opts.conversationId) {
      try {
        await emitObservation({
          conversationId: opts.conversationId,
          tool: step.toolProposal.name,
          ok: result.ok,
          outputOrError: result.ok
            ? (result.tool === "computer"
                ? humanizeComputerToolOutput(result.output || "")
                : result.output || "(ok)"
              ).slice(0, 500)
            : `${result.error}${(result as { message?: string }).message ? ` — ${(result as { message?: string }).message}` : ""}`,
          source: "chat_build",
        });
      } catch {
        /* event log é best-effort */
      }
    }

    const stepResult: BuildStep = {
      tool: step.toolProposal.name,
      ok: result.ok,
      detail: stepDetail(result),
    };
    steps.push(stepResult);
    await opts.onStep?.(stepResult);
    // Fencing no meio do passo: encerra nomeado, sem recuperação/retry
    // do modelo e sem executar mais nada deste fluxo.
    const fence = fencedToolKind(result);
    if (fence) {
      if (fence === "stopped") stoppedByUser = true;
      else redirectedByUser = true;
      break;
    }

    if (result.ok) {
      files.push(...extractBuildFiles(result));
      if (step.toolProposal.name === "computer") {
        absorbEvidence(result.output || "");
        lastComputerOutput = result.output || null;
        loopEvidence.successfulSteps = (loopEvidence.successfulSteps ?? 0) + 1;
        if (loopState === "retomando") loopState = "executando";
        // Progresso verificável (tela mudou) renova o orçamento até o
        // teto absoluto da rota; tela igual repetida não renova e, no
        // limite, vira bloqueio nomeado anti-loop.
        const fingerprint = `${loopEvidence.pageUrl ?? ""}|${(loopEvidence.snapshotText ?? "").slice(0, 400)}`;
        if (fingerprint !== lastProgressFingerprint) {
          lastProgressFingerprint = fingerprint;
          sameScreenSteps = 0;
          if (browserMode && opts.budgetMs === undefined) {
            deadlineMs = Math.min(deadlineMs + 60_000, 270_000);
          }
        } else if (++sameScreenSteps >= 4 && browserMode) {
          blockedReason = "a tela não mudou em vários passos seguidos — parei para não girar em loop sem progresso";
          loopState = "bloqueado_nomeado";
        }
      }
    }

    toolContextMessages.push({
      role: "user",
      content: result.ok
        ? `Tool ${step.toolProposal.name} result: ${result.output || "(empty)"}`
        : `Tool ${step.toolProposal.name} error: ${result.error}${
            (result as { message?: string }).message ? ` — ${(result as { message?: string }).message}` : ""
          }`,
    });

    // F1 costura do gate: escrita aguardando aprovação PAUSA o build com
    // checkpoint — antes GATE_PENDING voltava ok:true, o modelo declarava
    // sucesso e aprovar o card não retomava nada nem devolvia URL.
    const gatePending = result.ok ? parseGatePending(result.output || "") : null;
    if (gatePending) {
      waitingGate = { gateId: gatePending.gateId, provider: step.toolProposal.name, capability: gatePending.capability };
      toolContextMessages.push({
        role: "user",
        content:
          "A escrita acima aguarda aprovação humana no card. O build pausa aqui e retoma sozinho após a decisão, com o resultado real injetado neste contexto. Não repita a mesma chamada.",
      });
      break;
    }

    // PARADA DURA do loop (igual ao gate de escrita): login/captcha/
    // confirmação não voltam ao modelo como resultado comum — o estado
    // muda, o card/intervenção já está na conversa e a retomada reentra
    // pelo checkpoint quando a parte humana terminar.
    if (browserMode && result.ok && step.toolProposal.name === "computer") {
      const status = parseComputerToolStatus(result.output || "");
      if (status === "WAITING_HUMAN_LOGIN") {
        waitingLogin = true;
        loopEvidence.gateOpened = true;
        loopState = "esperando_login";
        break;
      }
      if (status === "WAITING_HUMAN_CHALLENGE" || status === "WAITING_HUMAN_CONFIRMATION") {
        waitingHuman = true;
        loopState = "esperando_humano";
        break;
      }
    }

    // RECUPERAÇÃO DE ERRO: falha recuperável tenta alternativa sozinho;
    // mesma falha repetida vira bloqueio nomeado (anti-loop-infinito);
    // controle humano/login espera você, sem insistência cega.
    if (browserMode && !result.ok) {
      lastNamedToolFailure =
        (result as { message?: string }).message?.trim() || result.error;
      const fingerprint = failureFingerprint(result.error, step.toolProposal.name);
      const repeats = (failureCounts.get(fingerprint) ?? 0) + 1;
      failureCounts.set(fingerprint, repeats);
      const recovery = classifyRecovery({
        error: result.error,
        message: (result as { message?: string }).message,
        snapshotText: loopEvidence.snapshotText,
        pageUrl: loopEvidence.pageUrl,
        pageTitle: loopEvidence.pageTitle,
        repeatCount: repeats,
        maxRepeats: 3,
      });
      if (recovery.action === "waiting_human") {
        waitingHuman = true;
        loopState = "esperando_humano";
        break;
      }
      if (recovery.action === "blocked") {
        blockedReason = recovery.reason;
        loopState = "bloqueado_nomeado";
        break;
      }
      toolContextMessages.push({
        role: "user",
        content:
          `Recuperação: ${recovery.reason}. Não repita a mesma ação do mesmo jeito: ` +
          "releia a tela (kind read) se precisar, escolha outro elemento/rótulo ou outro caminho e execute agora com a tool computer.",
      });
    }
  }

  // Nunca sobrescrever waiting_human (card de login/intervenção): o
  // último evento é o que a UI lê. Estado fino vai no payload. No stop
  // também não emite: a presença lê a missão parada, não um "erro".
  if (!pausedForHuman && !waitingLogin && !waitingHuman && !stoppedByUser && !redirectedByUser && opts.conversationId) {
    await emitComputerState(
      opts.conversationId,
      blockedReason || modelFailed || (steps.some((st) => !st.ok) && loopState !== "concluido_evidencia")
        ? "error"
        : "completed",
      blockedReason ?? `${steps.length} etapa(s) executada(s)`,
      { loopState }
    );
  }

  // Orçamento esgotado com trabalho pendente, calculado ANTES do fallback de
  // finalText (que preenche o texto de "em andamento"): não é conclusão — é
  // continuação automática com checkpoint no job durável.
  const budgetExhausted =
    !pausedForHuman && !waitingGate && !waitingLogin && !waitingHuman && !stoppedByUser && !redirectedByUser && !finalText && iterations > 0;
  // Browser com progresso NÃO bloqueia pedindo "continue": continua
  // sozinho em fatias com checkpoint (o chamador re-invoca no mesmo
  // pedido). Sem progresso ou fatias esgotadas → bloqueio nomeado.
  const browserSlices = opts.initialState?.browserSlices ?? 0;
  const browserCanContinue =
    browserMode && budgetExhausted && !blockedReason &&
    (loopEvidence.successfulSteps ?? 0) > 0 && browserSlices < 3;
  if (browserMode && budgetExhausted && !blockedReason && !browserCanContinue) {
    blockedReason = "usei o tempo desta rodada sem avançar o bastante para continuar sozinho";
    loopState = "bloqueado_nomeado";
  }

  if (!finalText) {
    finalText = waitingLogin
      ? humanizeComputerToolOutput(lastComputerOutput ?? deterministicDetail ?? JSON.stringify({ status: "WAITING_HUMAN_LOGIN", pageUrl: loopEvidence.pageUrl }))
      : waitingHuman
      ? "Parei esperando você no navegador (verificação/confirmação). Assuma o navegador, resolva e devolva o controle que eu retomo o objetivo daqui, sem repetir o pedido."
      : browserCanContinue
      ? "Continuando automaticamente do ponto onde parei, sem você precisar pedir — o objetivo segue aberto e eu retomo daqui com a tela atual."
      : blockedReason
      ? `Travei aqui e vou nomear o bloqueio: ${blockedReason}. O objetivo ficou salvo — assuma o navegador ou me peça para continuar que eu retomo daqui.`
      : waitingGate
      ? "Preciso da sua aprovação no card para continuar (repositório/publicação). Aprovando, eu retomo daqui e te trago o resultado — inclusive a URL, se houver deploy."
      : pausedForHuman
      ? "Controle assumido por você — o agente pausou. Devolva o controle e peça para continuar a criação."
      : browserMode
        ? deterministicDetail
          ? humanizeComputerToolOutput(deterministicDetail)
          : steps.some((st) => st.ok)
            ? `Executei no navegador (${steps.filter((st) => st.ok).length} de ${steps.length} passo(s) concluído(s)).`
            : "Não consegui executar no navegador: o modelo não propôs nenhuma ação. Seu pedido ficou registrado; tente de novo em instantes."
        : steps.length
          ? `Criação em andamento: ${steps.filter((st) => st.ok).length}/${steps.length} etapas concluídas. A execução continua automaticamente — isto NÃO é o resultado final.`
          : "Não foi possível iniciar a criação agora.";
  }

  // STOP vence qualquer texto anterior: parada nomeada, sem
  // checkpoint e sem retomada automática (continuing já é falso).
  if (stoppedByUser) {
    finalText = STOPPED_BY_USER_TEXT;
    loopState = "bloqueado_nomeado";
  }
  if (redirectedByUser) {
    finalText = REDIRECTED_BY_USER_TEXT;
    loopState = "bloqueado_nomeado";
  }

  // JSON interno da tool computer nunca vai para a tela, nem ecoado pelo
  // modelo: status cru sai e, se só restar o eco, vale a frase humanizada
  // do resultado real observado.
  if (browserMode && finalText && !stoppedByUser && !redirectedByUser) {
    finalText = scrubRawComputerJson(
      finalText,
      lastComputerOutput
        ? humanizeComputerToolOutput(lastComputerOutput)
        : deterministicDetail
          ? humanizeComputerToolOutput(deterministicDetail)
          : "Executei a ação no navegador."
    );
  }

  // Título pedido e título REAL lido: a resposta carrega o título mesmo
  // se o modelo respondeu genérico sem citá-lo (reteste #306: execução
  // sem título entregue). Só anexa o que a tool observou de verdade.
  if (
    browserMode &&
    !stoppedByUser &&
    !redirectedByUser &&
    deterministicTitle &&
    /\b(t[íi]tulo|title)\b/i.test(opts.userText) &&
    !finalText.includes(deterministicTitle)
  ) {
    finalText = `${finalText.trim()}\n\nTítulo exato da página: “${deterministicTitle}”.`;
  }

  // URL de deploy observada nas tools entra na entrega mesmo se o modelo
  // esqueceu de citar — evidência real, nunca URL inventada.
  const deployUrl = !browserMode && !stoppedByUser ? extractDeployUrl(toolContextMessages) : null;
  if (deployUrl && finalText && !finalText.includes(deployUrl)) {
    finalText = `${finalText.trim()}\n\nURL do deploy: ${deployUrl}`;
  }

  // F7: resultado da verificação chega à conversa — conferência dos
  // arquivos e, havendo deploy, fetch real da URL. Sem fingir teste
  // executado: o texto declara o papel do build da publicação.
  if (!browserMode && !waitingGate && !pausedForHuman && !stoppedByUser && finalText) {
    if (!lastVerifyReport && opts.conversationId && files.length > 0) {
      const generated = await readChatBuildSandboxFiles({
        userId: opts.userId,
        conversationId: opts.conversationId,
      });
      if (generated.length > 0) lastVerifyReport = verifyGeneratedFiles(generated);
    }
    const deployCheck = deployUrl ? await verifyDeployUrl(deployUrl).catch(() => null) : null;
    if (lastVerifyReport || deployCheck) {
      const reportText = formatVerifyReport(
        lastVerifyReport ?? { checked: 0, failures: [], skipped: [] },
        deployCheck
      );
      if (reportText && !finalText.includes("Verificação do código gerado")) {
        finalText = `${finalText.trim()}\n\n${reportText}`;
      }
    }
  }

  const createdFiles = files.length
    ? files.map((f) => `${f.path}${typeof f.size === "number" ? ` (${f.size} bytes)` : ""}`).join(", ")
    : "nenhum arquivo consistente registrado";

  // Entrega persistente: snapshot dos arquivos do sandbox na tabela
  // artifacts (best-effort; a entrega nunca mascara o resultado do build).
  let artifactsPersisted = 0;
  if (!pausedForHuman && !stoppedByUser && !redirectedByUser) {
    try {
      const delivery = await persistChatBuildArtifacts({ userId: opts.userId, conversationId: opts.conversationId });
      artifactsPersisted = delivery.persisted;
    } catch {
      artifactsPersisted = 0;
    }
  }
  const continuing = budgetExhausted && (!browserMode || browserCanContinue);
  // "completed" exige evidência real: pelo menos um arquivo no sandbox
  // (novo ou vindo do checkpoint — arquivos só existem após um passo ok) ou
  // entregue como artifact. Um modelo que só responde em texto, sem arquivo
  // e sem artifact, NÃO concluiu nada — é "failed", nunca "completed"
  // (antes virava SUCCEEDED no job durável).
  const hasEvidence =
    files.length > 0 ||
    artifactsPersisted > 0 ||
    (browserMode && loopState === "concluido_evidencia");

  // FATIA A: desfecho que o loop já sabe, registrado no run vigente
  // (só modo navegador; criação segue fora desta fatia). Esperando
  // login/humano/aprovação não é desfecho — o gate já está gravado.
  // Falha de registro LANÇA (falha fechada): não entregar conclusão
  // que o estado não registrou.
  if (browserMode && opts.conversationId && runIdentity && !stoppedByUser && !redirectedByUser) {
    if (pausedForHuman) {
      await recordTakeoverForConversation({
        conversationId: opts.conversationId,
        started: true,
        botId: opts.botId ?? null,
        userId: opts.userId,
        identity: runIdentity,
      });
    } else if (!waitingLogin && !waitingHuman && !waitingGate) {
      if (continuing) {
        await recordObservationForConversation(opts.conversationId, {
          budgetSlice: true,
          successfulSteps: loopEvidence.successfulSteps ?? 0,
          pageUrl: loopEvidence.pageUrl ?? undefined,
        }, undefined, runIdentity);
      } else if (blockedReason) {
        await recordRunOutcomeForConversation({
          conversationId: opts.conversationId,
          outcome: "failed",
          reason: blockedReason,
          identity: runIdentity,
        });
      } else if (modelFailed) {
        await recordRunOutcomeForConversation({
          conversationId: opts.conversationId,
          outcome: "failed",
          reason: "o modelo não respondeu neste passo",
          identity: runIdentity,
        });
      } else if (hasEvidence) {
        await recordRunOutcomeForConversation({
          conversationId: opts.conversationId,
          outcome: "completed",
          evidence: [
            loopEvidence.pageUrl ?? "",
            loopEvidence.pageTitle ?? "",
            `${loopEvidence.successfulSteps ?? 0} passo(s) de navegador com evidência`,
          ].filter(Boolean),
          identity: runIdentity,
        });
      } else {
        await recordRunOutcomeForConversation({
          conversationId: opts.conversationId,
          outcome: "failed",
          reason: "loop terminou sem evidência de conclusão",
          identity: runIdentity,
        });
      }
    }
  }

  return {
    executed: true,
    iterations,
    steps,
    files,
    finalText,
    ...(pausedForHuman ? { pausedForHuman: true } : {}),
    status: stoppedByUser || redirectedByUser
      ? ("stopped" as const)
      : waitingLogin
        ? ("waiting_login" as const)
      : waitingHuman
        ? ("waiting_human" as const)
        : blockedReason
          ? ("blocked" as const)
          : waitingGate
            ? ("waiting_approval" as const)
            : pausedForHuman
              ? ("paused_for_human" as const)
              : continuing
                ? ("continuing" as const)
                : hasEvidence
                  ? ("completed" as const)
                  : ("failed" as const),
    loopState,
    evidence: loopEvidence,
    ...(waitingGate ? { pendingGate: waitingGate } : {}),
    ...(!stoppedByUser && (continuing || waitingGate)
      ? {
          continuationState: {
            iterations,
            files,
            toolContextMessages: toolContextMessages.slice(-12),
            pendingGate: waitingGate,
            browserSlices: browserSlices + 1,
            computerStepSeq: nextComputerStepSeqValue,
          } as PersistedChatBuildState,
        }
      : {}),
    artifactsPersisted,
    notice: redirectedByUser
      ? `AVISO DO SISTEMA: o usuário redirecionou a execução para uma mensagem nova e este fluxo foi interrompido pelo fencing. Não execute mais nada deste fluxo nem prometa retomada automática dele.`
      : stoppedByUser
      ? `AVISO DO SISTEMA: o usuário pediu para parar e o fluxo parou antes do próximo passo. ` +
        `Etapas executadas até a parada: ${steps.map((s) => `${s.tool}:${s.ok ? "ok" : s.detail}`).join("; ") || "nenhuma"}. ` +
        `Não execute mais nada nem prometa retomada automática; só um pedido novo do usuário continua a tarefa.`
      : `AVISO DO SISTEMA (CRIAÇÃO NO CHAT): fluxo de criação executado NA CONVERSA via Software Factory sandboxada. ` +
      `Nenhuma missão foi criada — não cite missões nem o Cockpit. ` +
      `Etapas executadas: ${steps.map((s) => `${s.tool}:${s.ok ? "ok" : s.detail}`).join("; ") || "nenhuma"}. ` +
      `Arquivos no sandbox da conversa: ${createdFiles}. `
      + `Arquivos entregues como artifacts acessíveis ao usuário: ${artifactsPersisted}. ` +
      `Use esses dados reais para responder com o progresso e o resultado; convide o usuário a continuar/pedir ajustes na conversa.` +
      (pausedForHuman
        ? ` O fluxo foi PAUSADO porque o usuário assumiu o controle do Computador (mouse/teclado dele); administre apenas o que já foi executado e NÃO invente etapas futuras. Quando o usuário devolver o controle e pedir, continue de onde parou usando o sandbox persistido.`
        : ""),
  };
  } finally {
    // Atribuição acontece no closure captureRunIdentity; o cast evita
    // o narrowing para null do fluxo linear.
    (stopOwnershipHeartbeat as (() => void) | null)?.();
    if (opts.conversationId) releaseConversationBuild(opts.conversationId);
  }
}
