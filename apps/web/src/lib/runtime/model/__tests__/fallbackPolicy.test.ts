import { afterEach, describe, expect, it, vi } from "vitest";
import { getModelConfig } from "@/lib/runtime/model/config";

vi.mock("@/lib/runtime/model/config", () => ({
  getModelConfig: vi.fn(),
}));
import {
  isTransientCloudFailure,
  pickFallbackConfig,
  pickFallbackConfigs,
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
  it("rota primária mal configurada/sem saldo (400/401/402/403/404/422) tenta outra rota", () => {
    for (const status of [400, 401, 402, 403, 404, 422, 429, 503]) {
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

describe("pickFallbackConfigs — lista ordenada distinta para a cadeia", () => {
  function stubAllKeys() {
    for (const key of [
      "GROQ_API_KEY",
      "MODEL_API_KEY",
      "GEMINI_API_KEY",
      "OPENAI_API_KEY",
      "XAI_API_KEY",
      "OPENROUTER_API_KEY",
    ]) {
      vi.stubEnv(key, "");
    }
  }

  it("Groq provada não fica atrás de global/Gemini mortos", () => {
    stubAllKeys();
    vi.stubEnv("GEMINI_API_KEY", "gk-gemini");
    vi.stubEnv("GROQ_API_KEY", "gk-groq");
    // Global distinto (gateway) e Gemini vinham antes da Groq no tiro
    // único; na lista a Groq é a primeira contingência.
    vi.mocked(getModelConfig).mockReturnValue({
      provider: "openai",
      apiKey: "k-global",
      model: "modelo-global",
      baseUrl: "https://gateway.example/v1",
    });
    const primary: ModelConfig = {
      provider: "xai",
      apiKey: "k-primaria",
      model: "grok-4.6",
      baseUrl: "https://api.x.ai/v1",
    };
    const configs = pickFallbackConfigs(primary);
    expect(configs.map((c) => c.model)).toEqual([
      "openai/gpt-oss-20b",
      "openai/gpt-oss-120b",
      "modelo-global",
      "gemini-3.1-flash-lite",
      "grok-4.3",
    ]);
    expect(configs[0].model).toBe("openai/gpt-oss-20b");
    // Wrapper de compatibilidade = primeiro da lista.
    expect(pickFallbackConfig(primary)).toEqual(configs[0]);
  });

  it("rota provada da sala vem antes de base distinta e do irmão", () => {
    stubAllKeys();
    vi.stubEnv("GEMINI_API_KEY", "gk-gemini");
    vi.stubEnv("GROQ_API_KEY", "gk-groq");
    vi.mocked(getModelConfig).mockReturnValue(null);
    const primary: ModelConfig = {
      provider: "openai",
      apiKey: "gk-groq",
      model: "openai/gpt-oss-120b",
      baseUrl: "https://api.groq.com/openai/v1",
    };
    const configs = pickFallbackConfigs(primary);
    // Rota provada da sala (gpt-oss-20b) primeiro — bateria #348:
    // atrás de rotas mortas ela nunca era tentada.
    expect(configs.map((c) => c.model)).toEqual([
      "openai/gpt-oss-20b",
      "gemini-3.1-flash-lite",
    ]);
  });

  it("sem duplicatas nem a própria primária na lista", () => {
    stubAllKeys();
    vi.stubEnv("GROQ_API_KEY", "gk-groq");
    // Global idêntico ao candidato Groq: entra uma vez só.
    vi.mocked(getModelConfig).mockReturnValue({
      provider: "openai",
      apiKey: "gk-groq",
      model: "openai/gpt-oss-120b",
      baseUrl: "https://api.groq.com/openai/v1",
    });
    const primary: ModelConfig = {
      provider: "gemini",
      apiKey: "gk-gemini",
      model: "gemini-3.1-flash-lite",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    };
    const configs = pickFallbackConfigs(primary);
    const identities = configs.map((c) => `${c.baseUrl}|${c.model}`);
    expect(new Set(identities).size).toBe(identities.length);
    expect(identities).not.toContain(
      `${primary.baseUrl}|${primary.model}`
    );
    expect(configs[0].baseUrl).toBe("https://api.groq.com/openai/v1");
  });

  it("402 (sem saldo) dispara contingência; 402 não é transitório", () => {
    expect(shouldAttemptModelFallback(errWith(402))).toBe(true);
    expect(isTransientCloudFailure(errWith(402))).toBe(false);
  });
});

describe("rota provada da sala na contingência (bateria #348)", () => {
  it("primária xAI + GROQ_API_KEY: gpt-oss-20b é a primeira contingência", () => {
    vi.stubEnv("GROQ_API_KEY", "gk_test");
    vi.stubEnv("GEMINI_API_KEY", "gem_test");
    vi.stubEnv("XAI_API_KEY", "xai_test");
    vi.mocked(getModelConfig).mockReturnValue(null);
    const primary: ModelConfig = {
      provider: "xai",
      apiKey: "k",
      model: "grok-4.6",
      baseUrl: "https://api.x.ai/v1",
    };
    const chain = pickFallbackConfigs(primary);
    expect(chain[0]?.model).toBe("openai/gpt-oss-20b");
    expect(chain.slice(0, 3).map((c) => c.model)).toContain("openai/gpt-oss-20b");
  });

  it("primária Groq 120b: 20b primeiro, não atrás de rotas mortas", () => {
    vi.stubEnv("GROQ_API_KEY", "gk_test");
    vi.stubEnv("GEMINI_API_KEY", "gem_test");
    vi.stubEnv("XAI_API_KEY", "xai_test");
    vi.stubEnv("OPENAI_API_KEY", "oai_test");
    vi.mocked(getModelConfig).mockReturnValue(null);
    const primary: ModelConfig = {
      provider: "openai",
      apiKey: "gk_test",
      model: "openai/gpt-oss-120b",
      baseUrl: "https://api.groq.com/openai/v1",
    };
    expect(pickFallbackConfigs(primary)[0]?.model).toBe("openai/gpt-oss-20b");
  });
});
