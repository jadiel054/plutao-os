import type { ModelConfig, ModelMessage, ModelProviderId, ModelStepResult, ModelToolProposal } from "./types";
import {
  effectiveMaxCompletionTokens,
  fitMessagesToBudget,
  routeInputTokenBudget,
} from "./budget";

/**
 * Modelos de raciocínio da Groq (gpt-oss-20b/120b): os tokens de
 * raciocínio consomem o mesmo orçamento de conclusão que a resposta
 * (Groq docs/reasoning). Com o teto antigo (max_tokens: 1024) o
 * raciocínio podia comer o orçamento inteiro e devolver content vazio.
 * Por isso, para esses modelos, usa-se max_completion_tokens com folga +
 * reasoning_effort "low". `max_tokens` está depreciado na Groq em favor
 * de `max_completion_tokens` (docs/api-reference). `include_reasoning`
 * NÃO é enviado: a Groq devolve o raciocínio no campo `reasoning`
 * separado, fora de `content`.
 */
export const GPT_OSS_MAX_COMPLETION_TOKENS = 4096;

export function isGptOssModel(model: string): boolean {
  return model.includes("gpt-oss");
}

export type CompletionOptions = {
  maxCompletionTokens?: number;
  reasoningEffort?: "low" | "medium" | "high";
  signal?: AbortSignal;
  /** Timeout da chamada (não-stream: total; stream: inatividade). */
  timeoutMs?: number;
  /** Interno: reinicia o timeout de inatividade do stream. */
  poke?: () => void;
};

export const MODEL_CALL_TIMEOUT_MS = 90_000;
export const MODEL_STREAM_IDLE_TIMEOUT_MS = 60_000;

/**
 * Circuit-breaker por rota (base+modelo), em memória da instância:
 * 3 falhas seguidas abrem o circuito por 60s e a chamada seguinte
 * falha rápido com MODEL_CIRCUIT_OPEN (elegível a contingência) em
 * vez de pagar a latência da rota morta a cada envio/fila/retry.
 * Sucesso fecha. Serverless: cada instância tem o seu — é proteção
 * de latência, não fonte de verdade.
 */
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 60_000;
const circuitState = new Map<string, { failures: number; openUntil: number }>();

export function resetModelCircuitBreaker(): void {
  circuitState.clear();
}

function circuitKey(config: ModelConfig): string {
  return `${config.baseUrl}\0${config.model}`;
}

function assertCircuitClosed(config: ModelConfig): void {
  const state = circuitState.get(circuitKey(config));
  if (state && state.openUntil > Date.now()) {
    throw new ModelStreamError(
      `circuito aberto para ${config.model} após falhas seguidas; contingência deve assumir`,
      "MODEL_CIRCUIT_OPEN"
    );
  }
}

function recordRouteSuccess(config: ModelConfig): void {
  circuitState.delete(circuitKey(config));
}

function recordRouteFailure(config: ModelConfig): void {
  const key = circuitKey(config);
  const state = circuitState.get(key) ?? { failures: 0, openUntil: 0 };
  state.failures += 1;
  if (state.failures >= CIRCUIT_FAILURE_THRESHOLD) {
    state.openUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    state.failures = 0;
    console.warn(
      `[model-path] circuito aberto por ${CIRCUIT_COOLDOWN_MS / 1000}s: ${config.provider}:${config.model}@${config.baseUrl}`
    );
  }
  circuitState.set(key, state);
}

/** Payload ajustado ao orçamento da rota + log nomeado sem conteúdo/chave. */
function prepareMessages(
  config: ModelConfig,
  messages: ModelMessage[],
  options?: CompletionOptions
): ModelMessage[] {
  const budget = routeInputTokenBudget(config, options?.maxCompletionTokens);
  const fit = fitMessagesToBudget(messages, budget);
  if (fit.reduced) {
    console.warn(
      `[model-path] payload reduzido para a rota ${config.provider}:${config.model}: ~${fit.originalTokens} -> ~${fit.fittedTokens} tokens (orçamento ${fit.budgetTokens})`
    );
  }
  return fit.messages;
}

type TimeoutHandle = {
  signal: AbortSignal;
  timedOut: () => boolean;
  /** Stream: reinicia o relógio de inatividade a cada chunk. */
  poke: () => void;
  dispose: () => void;
};

function withTimeout(callerSignal: AbortSignal | undefined, timeoutMs: number): TimeoutHandle {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
  };
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  arm();
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    poke: arm,
    dispose: () => {
      if (timer) clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

function timeoutError(config: ModelConfig, timeoutMs: number): ModelStreamError {
  return new ModelStreamError(
    `modelo ${config.model} não respondeu em ${Math.round(timeoutMs / 1000)}s (timeout da rota)`,
    "MODEL_TIMEOUT"
  );
}

/**
 * Parâmetros de conclusão por modelo (só o teto/raciocínio mudam).
 * Sem teto explícito, mantém o comportamento histórico (gpt-oss com
 * folga de raciocínio, demais em 1024). Com teto explícito — o nível
 * de esforço escolhido no chat — o teto vale para TODOS os modelos,
 * senão Baixo/Médio/Alto/Máx seriam só rótulo fora do gpt-oss.
 */
export function completionParamsForModel(
  model: string,
  maxCompletionTokens?: number,
  reasoningEffort: "low" | "medium" | "high" = "low",
  config?: Pick<ModelConfig, "baseUrl" | "model">
): Record<string, unknown> {
  // Na Groq o teto de conclusão é limitado para entrada+conclusão
  // caber nos 8.000 TPM (budget.ts) — pedir 4.096 de conclusão com
  // payload grande era parte do estouro provado em produção.
  const effective = config
    ? effectiveMaxCompletionTokens(config, maxCompletionTokens)
    : maxCompletionTokens;
  if (isGptOssModel(model)) {
    return {
      max_completion_tokens: effective ?? GPT_OSS_MAX_COMPLETION_TOKENS,
      reasoning_effort: reasoningEffort,
    };
  }
  return { max_tokens: effective ?? 1024 };
}

/**
 * Sanitiza mensagens para enviar ao provedor de IA.
 * Mantém apenas 'role', 'content' e campos padronizados para chamadas compatíveis.
 * Descarta qualquer propriedade interna ou extra (ex.: 'source').
 */
export function sanitizeMessagesForProvider(messages: unknown[]): Record<string, unknown>[] {
  return messages.map((m) => {
    if (!m || typeof m !== "object") return m as Record<string, unknown>;
    const raw = m as Record<string, unknown>;
    const sanitized: Record<string, unknown> = {};
    if ("role" in raw && raw.role !== undefined) sanitized.role = raw.role;
    if ("content" in raw && raw.content !== undefined) sanitized.content = raw.content;
    if ("name" in raw && raw.name !== undefined) sanitized.name = raw.name;
    if ("tool_call_id" in raw && raw.tool_call_id !== undefined) sanitized.tool_call_id = raw.tool_call_id;
    if ("tool_calls" in raw && raw.tool_calls !== undefined) sanitized.tool_calls = raw.tool_calls;
    return sanitized;
  });
}

/**
 * Erro tipado do stream do modelo: payload de erro embutido no SSE
 * (HTTP 200 com `{"error":...}`) ou término por limite de tokens sem
 * nenhum conteúdo. Antes os dois eram engolidos pelo parser e a rota
 * recebia "" — saída vazia repetida sem causa nomeada nem fallback.
 * `code` permite à política de fallback tratar como falha de rota.
 */
export class ModelStreamError extends Error {
  code: string;
  httpStatus?: number;
  http_status?: number;
  constructor(message: string, code: string, httpStatus?: number) {
    super(message);
    this.name = "ModelStreamError";
    this.code = code;
    if (httpStatus !== undefined) {
      this.httpStatus = httpStatus;
      this.http_status = httpStatus;
    }
  }
}

type ProviderChoice = {
  delta?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown };
  message?: { content?: unknown };
  text?: unknown;
  finish_reason?: unknown;
  finishReason?: unknown;
};

/** Conteúdo de um delta/mensagem: string ou partes [{type:"text",text}]. */
export function providerContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const rec = part as Record<string, unknown>;
          if (typeof rec.text === "string") return rec.text;
          if (typeof rec.content === "string") return rec.content;
        }
        return "";
      })
      .join("");
  }
  return "";
}

function providerErrorFromPayload(parsed: unknown): ModelStreamError | null {
  if (!parsed || typeof parsed !== "object") return null;
  const err = (parsed as Record<string, unknown>).error;
  if (!err) return null;
  if (typeof err === "string" && err.trim()) {
    return new ModelStreamError(err.trim(), "MODEL_STREAM_ERROR");
  }
  if (typeof err === "object") {
    const rec = err as Record<string, unknown>;
    const message =
      typeof rec.message === "string" && rec.message.trim()
        ? rec.message.trim()
        : "provedor devolveu erro no stream";
    const status =
      typeof rec.code === "number" && rec.code >= 400 && rec.code <= 599
        ? rec.code
        : typeof rec.status === "number" && rec.status >= 400 && rec.status <= 599
          ? rec.status
          : undefined;
    return new ModelStreamError(message, "MODEL_STREAM_ERROR", status);
  }
  return null;
}

/**
 * Chamadas de conversação em formato compatível.
 */
async function* streamChatCompletionInner(
  config: ModelConfig,
  messages: ModelMessage[],
  options?: CompletionOptions
): AsyncGenerator<string, { provider: ModelProviderId; model: string; fullContent: string; latencyMs: number }, void> {
  const start = Date.now();
  const res = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    signal: options?.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages: sanitizeMessagesForProvider(messages),
      temperature: 0.2,
      ...completionParamsForModel(config.model, options?.maxCompletionTokens, options?.reasoningEffort, config),
      stream: true,
    }),
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    const msg = body.error?.message || `provider HTTP ${res.status}`;
    const err = new Error(msg) as Error & { http_status?: number; httpStatus?: number; retryAfter?: string | null };
    err.http_status = res.status;
    err.httpStatus = res.status;
    err.retryAfter = res.headers.get("retry-after");
    throw err;
  }

  if (!res.body) {
    throw new ModelStreamError(
      "No response body for streaming chat completion",
      "MODEL_STREAM_NO_BODY"
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let fullContent = "";
  let finishReason = "";

  // Uma linha SSE -> texto de conteúdo ("" se heartbeat/[DONE]/raciocínio).
  // Erro embutido LANÇA: nunca vira saída vazia silenciosa.
  const consumeLine = (line: string): string => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(":")) return "";
    // `data:` com ou sem espaço (provedores variam; o parser antigo só
    // aceitava "data: " e descartava o stream inteiro dos outros).
    const dataMatch = trimmed.match(/^data:\s?(.*)$/);
    if (!dataMatch) return "";
    const jsonStr = dataMatch[1].trim();
    if (!jsonStr || jsonStr === "[DONE]") return "";
    let parsed: { choices?: ProviderChoice[] };
    try {
      parsed = JSON.parse(jsonStr) as { choices?: ProviderChoice[] };
    } catch {
      return ""; // linha parcial/keep-alive não-JSON: ignora, não inventa
    }
    const providerError = providerErrorFromPayload(parsed);
    if (providerError) throw providerError;
    const choice = parsed.choices?.[0];
    if (!choice) return "";
    const finish = choice.finish_reason ?? choice.finishReason;
    if (typeof finish === "string" && finish) finishReason = finish;
    return (
      providerContentText(choice.delta?.content) ||
      providerContentText(choice.message?.content) ||
      providerContentText(choice.text)
    );
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      options?.poke?.();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const delta = consumeLine(line);
        if (delta) {
          fullContent += delta;
          yield delta;
        }
      }
    }
    // Resto do buffer: último evento sem "\n" final era DESCARTADO —
    // resposta curta inteira podia sumir e virar saída vazia.
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split("\n")) {
        const delta = consumeLine(line);
        if (delta) {
          fullContent += delta;
          yield delta;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  // Limite de tokens com ZERO conteúdo (raciocínio comeu o orçamento):
  // falha de rota nomeada para o fallback trocar de modelo — retry no
  // mesmo teto repetiria o vazio. Com conteúdo parcial, entrega o parcial.
  if (!fullContent.trim() && /^(length|max_tokens|max_output_tokens)$/i.test(finishReason)) {
    throw new ModelStreamError(
      `modelo ${config.model} terminou por limite de tokens sem devolver conteúdo`,
      "MODEL_EMPTY_LENGTH"
    );
  }

  const latencyMs = Date.now() - start;
  return {
    provider: config.provider,
    model: config.model,
    fullContent,
    latencyMs,
  };
}

async function chatCompletionInner(
  config: ModelConfig,
  messages: ModelMessage[],
  options?: CompletionOptions
): Promise<ModelStepResult> {
  const start = Date.now();
  const res = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    signal: options?.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages: sanitizeMessagesForProvider(messages),
      temperature: 0.2,
      ...completionParamsForModel(config.model, options?.maxCompletionTokens, options?.reasoningEffort, config),
    }),
  });

  const latencyMs = Date.now() - start;
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
    choices?: Array<{
      message?: { content?: unknown };
      text?: unknown;
      finish_reason?: unknown;
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  if (!res.ok) {
    const msg = body.error?.message || `provider HTTP ${res.status}`;
    const err = new Error(msg) as Error & { http_status?: number; httpStatus?: number; retryAfter?: string | null };
    err.http_status = res.status;
    err.httpStatus = res.status;
    err.retryAfter = res.headers.get("retry-after");
    throw err;
  }
  // HTTP 200 com payload de erro (gateway): também é falha, não vazio.
  const providerError = providerErrorFromPayload(body);
  if (providerError) throw providerError;

  const choice = body.choices?.[0];
  const content = (
    providerContentText(choice?.message?.content) || providerContentText(choice?.text)
  ).trim();
  if (
    !content &&
    typeof choice?.finish_reason === "string" &&
    /^(length|max_tokens|max_output_tokens)$/i.test(choice.finish_reason)
  ) {
    throw new ModelStreamError(
      `modelo ${config.model} terminou por limite de tokens sem devolver conteúdo`,
      "MODEL_EMPTY_LENGTH"
    );
  }
  return {
    provider: config.provider,
    model: config.model,
    content,
    toolProposal: parseToolProposal(content),
    usage: {
      promptTokens: body.usage?.prompt_tokens,
      completionTokens: body.usage?.completion_tokens,
    },
    latencyMs,
  };
}


/**
 * Entrada única stream: circuit-breaker, orçamento por rota e
 * timeout de inatividade valem para TODOS os caminhos. Timeout vira
 * MODEL_TIMEOUT (elegível a contingência); abort do usuário relança
 * como abort — stop não é falha de modelo.
 */
export async function* streamChatCompletion(
  config: ModelConfig,
  messages: ModelMessage[],
  options?: CompletionOptions
): AsyncGenerator<string, { provider: ModelProviderId; model: string; fullContent: string; latencyMs: number }, void> {
  assertCircuitClosed(config);
  const timeoutMs = options?.timeoutMs ?? MODEL_STREAM_IDLE_TIMEOUT_MS;
  const timeout = withTimeout(options?.signal, timeoutMs);
  try {
    const fitted = prepareMessages(config, messages, options);
    const generator = streamChatCompletionInner(config, fitted, {
      ...options,
      signal: timeout.signal,
      poke: timeout.poke,
    });
    for (;;) {
      const step = await generator.next();
      if (step.done) {
        recordRouteSuccess(config);
        return step.value;
      }
      yield step.value;
    }
  } catch (err) {
    if (timeout.timedOut()) {
      recordRouteFailure(config);
      throw timeoutError(config, timeoutMs);
    }
    if (!options?.signal?.aborted) recordRouteFailure(config);
    throw err;
  } finally {
    timeout.dispose();
  }
}

/** Entrada única não-stream: mesmo contrato do stream. */
export async function chatCompletion(
  config: ModelConfig,
  messages: ModelMessage[],
  options?: CompletionOptions
): Promise<ModelStepResult> {
  assertCircuitClosed(config);
  const timeoutMs = options?.timeoutMs ?? MODEL_CALL_TIMEOUT_MS;
  const timeout = withTimeout(options?.signal, timeoutMs);
  try {
    const fitted = prepareMessages(config, messages, options);
    const result = await chatCompletionInner(config, fitted, {
      ...options,
      signal: timeout.signal,
    });
    recordRouteSuccess(config);
    return result;
  } catch (err) {
    if (timeout.timedOut()) {
      recordRouteFailure(config);
      throw timeoutError(config, timeoutMs);
    }
    if (!options?.signal?.aborted) recordRouteFailure(config);
    throw err;
  } finally {
    timeout.dispose();
  }
}

/**
 * Accepts either pure JSON or a fenced block:
 * {"tool":"note","input":"..."}
 */
export function parseToolProposal(content: string): ModelToolProposal | null {
  const trimmed = content.trim();
  const candidates: string[] = [trimmed];

  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) candidates.unshift(fence[1].trim());

  const inline = trimmed.match(/\{[\s\S]*"tool"[\s\S]*\}/);
  if (inline) candidates.unshift(inline[0]);

  for (const c of candidates) {
    try {
      const obj = JSON.parse(c) as { tool?: unknown; name?: unknown; input?: unknown };
      const name = String(obj.tool ?? obj.name ?? "").trim();
      const input = obj.input != null ? String(obj.input) : "";
      if (name) return { name, input };
    } catch {
      /* try next */
    }
  }
  return null;
}
