import { afterEach, describe, expect, it, vi } from "vitest";
import { getModelConfig } from "@/lib/runtime/model/config";

vi.mock("@/lib/runtime/model/config", () => ({
  getModelConfig: vi.fn(),
}));
import {
  isTransientCloudFailure,
  pickFallbackConfig,
  shouldAttemptModelFallback,
} from "../resolveConfig";
import type { ModelConfig } from "../types";

function errWith(status?: number, message = "boom"): Error {
  const e = new Error(message) as Error & { httpStatus?: number };
  if (status !== undefined) e.httpStatus = status;
  return e;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("isTransientCloudFailure", () => {
  it("permite 408, 429 e 5xx", () => {
    expect(isTransientCloudFailure(errWith(408))).toBe(true);
    expect(isTransientCloudFailure(errWith(429))).toBe(true);
    expect(isTransientCloudFailure(errWith(500))).toBe(true);
    expect(isTransientCloudFailure(errWith(503))).toBe(true);
  });

  it("PROIBE demais 4xx (401/402/403/404/413/422/400)", () => {
    for (const s of [400, 401, 402, 403, 404, 413, 422]) {
      expect(isTransientCloudFailure(errWith(s))).toBe(false);
    }
  });

  it("sem status, aceita falhas de rede/timeout identificadas", () => {
    expect(isTransientCloudFailure(new Error("fetch failed"))).toBe(true);
    expect(isTransientCloudFailure(new Error("socket hang up"))).toBe(true);
    const e = new Error("request failed");
    (e as Error & { code?: string }).code = "ECONNRESET";
    expect(isTransientCloudFailure(e)).toBe(true);
  });

  it("sem status, rejeita erro genérico (não inventa fallback por regex de código na mensagem)", () => {
    expect(isTransientCloudFailure(new Error("provider HTTP 500 says quota 401 exhausted"))).toBe(false);
  });
});

describe("pickFallbackConfig", () => {
  it("retorna alternativa DISTINTA da primária", () => {
    vi.stubEnv("GROQ_API_KEY", "gk_test");
    vi.stubEnv("MODEL_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    const primary: ModelConfig = { provider: "openai", apiKey: "k", model: "openai/gpt-oss-120b", baseUrl: "https://api.groq.com/openai/v1" };
    const fb = pickFallbackConfig(primary);
    expect(fb).not.toBeNull();
    expect(fb!.provider + fb!.model + fb!.baseUrl).not.toBe(primary.provider + primary.model + primary.baseUrl);
  });

  it("retorna null quando não há alternativa disponível", () => {
    vi.stubEnv("GROQ_API_KEY", "");
    vi.stubEnv("MODEL_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("XAI_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.mocked(getModelConfig).mockReturnValue(null);
    const primary: ModelConfig = { provider: "openai", apiKey: "k", model: "m", baseUrl: "https://api.groq.com/openai/v1" };
    expect(pickFallbackConfig(primary)).toBeNull();
  });

  it("NUNCA usa MODEL_API_KEY (ex.: Apinex sk-apx) como chave do Groq", () => {
    // Regressão Bot Loja v1: MODEL_API_KEY é a chave do provedor principal
    // global e pode ser de outro gateway; o fallback Groq exige GROQ_API_KEY
    // separada. Sem ela, não há candidato Groq — mesmo com MODEL_API_KEY setada.
    vi.stubEnv("GROQ_API_KEY", "");
    vi.stubEnv("MODEL_API_KEY", "sk-apx-teste-outro-gateway");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.mocked(getModelConfig).mockReturnValue(null);
    const primary: ModelConfig = { provider: "gemini", apiKey: "gk-gemini", model: "gemini-3.1-flash-lite", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" };
    const fb = pickFallbackConfig(primary);
    // Sem candidato Groq (MODEL_API_KEY nunca cruza para api.groq.com);
    // a contingência é o modelo irmão na MESMA rota/chave Gemini.
    expect(fb?.baseUrl).not.toContain("groq.com");
    expect(fb?.model).toBe("gemini-3.1-pro");
  });

  it("fallback desativado é decisão do chamador (route não chama pickFallbackConfig)", () => {
    // A rota só invoca pickFallbackConfig quando autoFallbackEnabled; o teste
    // documenta o contrato: sem chamada, sem fallback.
    const primary: ModelConfig = { provider: "openai", apiKey: "k", model: "m", baseUrl: "https://x" };
    vi.stubEnv("GROQ_API_KEY", "gk");
    expect(pickFallbackConfig(primary)).not.toBeNull();
  });
});

describe("shouldAttemptModelFallback + contingência com uma credencial", () => {
  it("rota primária mal configurada (400/401/403/404/422) tenta outra rota", () => {
    for (const status of [400, 401, 403, 404, 422, 429, 503]) {
      expect(shouldAttemptModelFallback(errWith(status))).toBe(true);
    }
    expect(
      shouldAttemptModelFallback(
        Object.assign(new Error("vazio por limite"), { code: "MODEL_EMPTY_LENGTH" })
      )
    ).toBe(true);
  });

  it("recusa de conteúdo não troca de modelo para contornar", () => {
    expect(
      shouldAttemptModelFallback(errWith(400, "content policy violation"))
    ).toBe(false);
  });

  it("só MODEL_API_KEY (primária global grok-4.6): irmão grok-4.3 na mesma rota", () => {
    vi.stubEnv("GROQ_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("XAI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const primary: ModelConfig = {
      provider: "xai",
      apiKey: "k-global",
      model: "grok-4.6",
      baseUrl: "https://api.x.ai/v1",
    };
    vi.mocked(getModelConfig).mockReturnValue(primary);
    const fb = pickFallbackConfig(primary);
    expect(fb?.model).toBe("grok-4.3");
    expect(fb?.baseUrl).toBe("https://api.x.ai/v1");
    expect(fb?.apiKey).toBe("k-global");
  });
});
