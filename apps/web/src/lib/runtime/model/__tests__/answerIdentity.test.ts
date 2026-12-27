import { afterEach, describe, expect, it, vi } from "vitest";
import { callModelWithContingency } from "../path";
import { resetModelCircuitBreaker } from "../client";
import { callModelWithRetry } from "../modelCall";
import { buildTurnTrace } from "@/lib/chat/simulationGuard";
import { sanitizeMessageMetadata } from "@/lib/chat/historySanitize";
import type { ModelConfig, ModelStepResult } from "../types";

const primary: ModelConfig = {
  provider: "xai",
  apiKey: "test-primary",
  model: "grok-4.6",
  baseUrl: "https://api.x.ai/v1",
};
const contingency: ModelConfig = {
  provider: "openai",
  apiKey: "test-contingency",
  model: "openai/gpt-oss-120b",
  baseUrl: "https://api.groq.com/openai/v1",
};

function okJson(content: string) {
  return {
    ok: true,
    status: 200,
    headers: { get: (): null => null },
    json: async () => ({ choices: [{ message: { content } }] }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetModelCircuitBreaker();
});

describe("identidade de quem respondeu (Frente B)", () => {
  it("primária responde: identidade é a primária, usedFallback=false", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => okJson("oi")));
    const out = await callModelWithContingency({
      primary,
      messages: [{ role: "user", content: "oi" }],
      pathLabel: "teste",
      fallbackConfigs: [contingency],
    });
    expect(out.usedFallback).toBe(false);
    expect(out.result.provider).toBe("xai");
    expect(out.result.model).toBe("grok-4.6");
    expect(out.result.usedFallback).toBe(false);
    expect(out.result.primaryModel).toBe("grok-4.6");
  });

  it("contingência responde: identidade é a da contingência, primária registrada à parte", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("api.x.ai")) {
          return {
            ok: false,
            status: 503,
            headers: { get: (): null => null },
            json: async () => ({ error: { message: "down" } }),
            text: async () => "down",
          };
        }
        return okJson("resposta da contingência");
      })
    );
    const out = await callModelWithContingency({
      primary,
      messages: [{ role: "user", content: "oi" }],
      pathLabel: "teste",
      fallbackConfigs: [contingency],
    });
    expect(out.usedFallback).toBe(true);
    // Nunca registrar a primária como se ela tivesse respondido.
    expect(out.result.provider).toBe("openai");
    expect(out.result.model).toBe("openai/gpt-oss-120b");
    expect(out.result.usedFallback).toBe(true);
    expect(out.result.primaryProvider).toBe("xai");
    expect(out.result.primaryModel).toBe("grok-4.6");
  });

  it("retry de missão devolve provider/model de quem respondeu, não os configurados", async () => {
    const answered: ModelStepResult = {
      provider: "openai",
      model: "openai/gpt-oss-120b",
      content: "ok",
      toolProposal: null,
      latencyMs: 5,
      usedFallback: true,
      primaryProvider: "xai",
      primaryModel: "grok-4.6",
    };
    const out = await callModelWithRetry(
      {
        getProviderType: () => "xai",
        getModelId: () => "grok-4.6",
        callModel: async () => answered,
      },
      [{ role: "user", content: "oi" }],
      { retries: 0 }
    );
    expect(out.providerType).toBe("openai");
    expect(out.modelId).toBe("openai/gpt-oss-120b");
    expect(out.result.usedFallback).toBe(true);
  });

  it("trace do turno guarda a identidade e ela sobrevive à sanitização do histórico", () => {
    const trace = buildTurnTrace({
      manifestVersion: "v1",
      executedEvidence: [],
      decision: { blocked: false, claims: [] },
      modelIdentity: {
        provider: "openai",
        answeredModel: "openai/gpt-oss-120b",
        usedFallback: true,
        primaryProvider: "xai",
        primaryModel: "grok-4.6",
      },
    });
    const persisted = sanitizeMessageMetadata({ trace: { turn: trace } }) as {
      trace: { turn: typeof trace };
    };
    expect(persisted.trace.turn.modelIdentity).toEqual({
      provider: "openai",
      answeredModel: "openai/gpt-oss-120b",
      usedFallback: true,
      primaryProvider: "xai",
      primaryModel: "grok-4.6",
    });
  });

  it("dump interno genérico `model` continua removido do histórico (não regrediu)", () => {
    const persisted = sanitizeMessageMetadata({
      trace: { toolCalls: [{ provider: "github", model: "interno", org: "x" }] },
    }) as { trace: { toolCalls: Array<Record<string, unknown>> } };
    expect(persisted.trace.toolCalls[0]).toEqual({ provider: "github" });
  });
});
