import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatCompletion,
  completionParamsForModel,
  GPT_OSS_MAX_COMPLETION_TOKENS,
  streamChatCompletion,
} from "../client";
import type { ModelConfig } from "../types";

function groqConfig(model: string): ModelConfig {
  return { provider: "openai", apiKey: "k-test", model, baseUrl: "https://api.groq.com/openai/v1" };
}

function okJsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => body,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("completionParamsForModel — modelos de raciocínio gpt-oss", () => {
  it("gpt-oss usa max_completion_tokens com folga + reasoning_effort low, sem max_tokens", () => {
    const params = completionParamsForModel("openai/gpt-oss-120b");
    expect(params).toEqual({
      max_completion_tokens: GPT_OSS_MAX_COMPLETION_TOKENS,
      reasoning_effort: "low",
    });
    expect(GPT_OSS_MAX_COMPLETION_TOKENS).toBeGreaterThanOrEqual(4096);
    expect(completionParamsForModel("openai/gpt-oss-20b")).toEqual({
      max_completion_tokens: GPT_OSS_MAX_COMPLETION_TOKENS,
      reasoning_effort: "low",
    });
  });

  it("modelo comum mantém max_tokens: 1024", () => {
    expect(completionParamsForModel("gpt-4o-mini")).toEqual({ max_tokens: 1024 });
    expect(completionParamsForModel("llama-3.3-70b-versatile")).toEqual({ max_tokens: 1024 });
  });
});

describe("chatCompletion — corpo enviado por modelo", () => {
  it("gpt-oss-120b não envia max_tokens (depreciado) e pede reasoning low", async () => {
    let sentBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body?: string }) => {
        sentBody = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
        return okJsonResponse({
          choices: [{ message: { content: " ranking ok " } }],
          usage: { prompt_tokens: 10, completion_tokens: 20 },
        });
      })
    );

    const res = await chatCompletion(groqConfig("openai/gpt-oss-120b"), [
      { role: "user", content: "oi" },
    ]);

    expect(res.content).toBe("ranking ok");
    expect(sentBody.model).toBe("openai/gpt-oss-120b");
    expect(sentBody.max_completion_tokens).toBe(GPT_OSS_MAX_COMPLETION_TOKENS);
    expect(sentBody.reasoning_effort).toBe("low");
    expect(sentBody).not.toHaveProperty("max_tokens");
    expect(sentBody).not.toHaveProperty("include_reasoning");
  });

  it("modelo comum continua com max_tokens: 1024", async () => {
    let sentBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body?: string }) => {
        sentBody = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
        return okJsonResponse({
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 5, completion_tokens: 5 },
        });
      })
    );

    await chatCompletion(groqConfig("gpt-4o-mini"), [{ role: "user", content: "oi" }]);

    expect(sentBody.max_tokens).toBe(1024);
    expect(sentBody).not.toHaveProperty("max_completion_tokens");
    expect(sentBody).not.toHaveProperty("reasoning_effort");
  });
});

describe("streamChatCompletion — corpo enviado por modelo", () => {
  it("gpt-oss-120b usa os mesmos parâmetros de raciocínio no stream", async () => {
    let sentBody: Record<string, unknown> = {};
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"content":"olá"}}]}\n\ndata: [DONE]\n')
        );
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body?: string }) => {
        sentBody = JSON.parse(init.body ?? "{}") as Record<string, unknown>;
        return { ok: true, status: 200, headers: { get: () => null }, body: stream };
      })
    );

    const gen = streamChatCompletion(groqConfig("openai/gpt-oss-120b"), [
      { role: "user", content: "oi" },
    ]);
    const chunks: string[] = [];
    let final: Awaited<ReturnType<typeof gen.next>> | null = null;
    for (;;) {
      const step = await gen.next();
      if (step.done) {
        final = step;
        break;
      }
      chunks.push(step.value);
    }

    expect(chunks.join("")).toBe("olá");
    expect(final?.value.fullContent).toBe("olá");
    expect(sentBody.max_completion_tokens).toBe(GPT_OSS_MAX_COMPLETION_TOKENS);
    expect(sentBody.reasoning_effort).toBe("low");
    expect(sentBody).not.toHaveProperty("max_tokens");
  });
});
