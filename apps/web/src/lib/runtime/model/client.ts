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
    throw new Error("No response body for streaming chat completion");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let fullContent = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(":")) continue;
        if (trimmed === "data: [DONE]") continue;

        if (trimmed.startsWith("data: ")) {
          const jsonStr = trimmed.slice(6);
          try {
            const parsed = JSON.parse(jsonStr) as {
              choices?: Array<{ delta?: { content?: string | null } }>;
            };
            const delta = parsed.choices?.[0]?.delta?.content;
            if (delta) {
              fullContent += delta;
              yield delta;
            }
          } catch {
            /* ignore parse errors for partial lines */
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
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
    choices?: Array<{ message?: { content?: string | null } }>;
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

  const content = body.choices?.[0]?.message?.content?.trim() || "";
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
