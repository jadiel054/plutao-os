import type { ModelConfig, ModelMessage, ModelProviderId, ModelStepResult, ModelToolProposal } from "./types";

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
};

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
  reasoningEffort: "low" | "medium" | "high" = "low"
): Record<string, unknown> {
  if (isGptOssModel(model)) {
    return {
      max_completion_tokens: maxCompletionTokens ?? GPT_OSS_MAX_COMPLETION_TOKENS,
      reasoning_effort: reasoningEffort,
    };
  }
  return { max_tokens: maxCompletionTokens ?? 1024 };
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
export async function* streamChatCompletion(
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
      ...completionParamsForModel(config.model, options?.maxCompletionTokens, options?.reasoningEffort),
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

export async function chatCompletion(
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
      ...completionParamsForModel(config.model, options?.maxCompletionTokens, options?.reasoningEffort),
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
