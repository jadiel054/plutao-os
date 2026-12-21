import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getModelConfig } from "../config";

const ENV_KEYS = [
  "MODEL_PROVIDER",
  "MODEL_API_KEY",
  "MODEL_NAME",
  "MODEL_BASE_URL",
  "XAI_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
] as const;

beforeEach(() => {
  for (const key of ENV_KEYS) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getModelConfig — sem chave cruzada de outro provedor", () => {
  it("provedor openai declarado NÃO usa XAI_API_KEY na rota da OpenAI", () => {
    vi.stubEnv("MODEL_PROVIDER", "openai");
    vi.stubEnv("XAI_API_KEY", "chave-xai");
    expect(getModelConfig()).toBeNull();
  });

  it("provedor xai declarado NÃO usa OPENAI_API_KEY na rota da xAI", () => {
    vi.stubEnv("MODEL_PROVIDER", "xai");
    vi.stubEnv("OPENAI_API_KEY", "chave-openai");
    expect(getModelConfig()).toBeNull();
  });

  it("provedor gemini declarado NÃO usa chave de outro provedor", () => {
    vi.stubEnv("MODEL_PROVIDER", "gemini");
    vi.stubEnv("OPENAI_API_KEY", "chave-openai");
    vi.stubEnv("XAI_API_KEY", "chave-xai");
    vi.stubEnv("GROQ_API_KEY", "chave-groq");
    expect(getModelConfig()).toBeNull();
  });

  it("MODEL_API_KEY genérica continua valendo para a rota declarada", () => {
    vi.stubEnv("MODEL_PROVIDER", "openai");
    vi.stubEnv("MODEL_API_KEY", "chave-generica");
    const config = getModelConfig();
    expect(config?.provider).toBe("openai");
    expect(config?.apiKey).toBe("chave-generica");
    expect(config?.baseUrl).toBe("https://api.openai.com/v1");
  });

  it("chave específica do provedor declarado é usada na própria rota", () => {
    vi.stubEnv("MODEL_PROVIDER", "gemini");
    vi.stubEnv("GEMINI_API_KEY", "chave-gemini");
    vi.stubEnv("OPENAI_API_KEY", "chave-openai");
    const config = getModelConfig();
    expect(config?.provider).toBe("gemini");
    expect(config?.apiKey).toBe("chave-gemini");
    expect(config?.model).toBe("gemini-3.1-flash-lite");
  });
});

describe("getModelConfig — Groq não é ignorada", () => {
  it("só GROQ_API_KEY no ambiente configura a rota Groq", () => {
    vi.stubEnv("GROQ_API_KEY", "chave-groq");
    const config = getModelConfig();
    expect(config).toEqual({
      provider: "openai",
      apiKey: "chave-groq",
      model: "openai/gpt-oss-120b",
      baseUrl: "https://api.groq.com/openai/v1",
    });
  });

  it("MODEL_PROVIDER=groq usa GROQ_API_KEY na base da Groq (não cai em xai)", () => {
    vi.stubEnv("MODEL_PROVIDER", "groq");
    vi.stubEnv("GROQ_API_KEY", "chave-groq");
    vi.stubEnv("XAI_API_KEY", "chave-xai");
    const config = getModelConfig();
    expect(config?.apiKey).toBe("chave-groq");
    expect(config?.baseUrl).toBe("https://api.groq.com/openai/v1");
    expect(config?.model).toBe("openai/gpt-oss-120b");
  });

  it("MODEL_PROVIDER=groq sem chave da Groq é null, sem cruzar a da OpenAI", () => {
    vi.stubEnv("MODEL_PROVIDER", "groq");
    vi.stubEnv("OPENAI_API_KEY", "chave-openai");
    expect(getModelConfig()).toBeNull();
  });

  it("sem provedor declarado, só OPENAI_API_KEY infere a rota OpenAI", () => {
    vi.stubEnv("OPENAI_API_KEY", "chave-openai");
    const config = getModelConfig();
    expect(config?.provider).toBe("openai");
    expect(config?.apiKey).toBe("chave-openai");
    expect(config?.baseUrl).toBe("https://api.openai.com/v1");
  });

  it("sem nenhuma chave retorna null", () => {
    expect(getModelConfig()).toBeNull();
  });
});
