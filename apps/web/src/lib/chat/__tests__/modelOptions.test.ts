import { afterEach, describe, expect, it, vi } from "vitest";
import { PRESET_MODELS } from "@plutao/domain";
import {
  CHAT_CLOUD_MODELS,
  findChatCloudModel,
  isChatCloudModelId,
} from "@/lib/chat/modelOptions";
import { getCloudRoute, resolveCloudModelConfig } from "@/lib/runtime/model/resolveConfig";

describe("catálogo do seletor lista só modelos reais", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("inclui todos os cloud do PRESET e os Grok com rota real", () => {
    const ids = CHAT_CLOUD_MODELS.map((m) => m.id);
    for (const preset of PRESET_MODELS.filter(
      (m) => m.providerType === "cloud" && !m.comingSoon
    )) {
      expect(ids).toContain(preset.id);
    }
    expect(ids).toContain("groq/gpt-oss-20b");
    expect(ids).toContain("groq/gpt-oss-120b");
    expect(ids).toContain("gemini/gemini-3.1-flash-lite");
    expect(ids).toContain("xai/grok-4.6");
    expect(ids).toContain("xai/grok-4.3");
    // Sem duplicados.
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("não lista modelo morto nem comingSoon", () => {
    const ids = CHAT_CLOUD_MODELS.map((m) => m.id);
    expect(ids).not.toContain("groq/llama-3.3-70b-versatile");
    expect(ids).not.toContain("groq/deepseek-r1-distill-llama-70b");
    expect(ids.some((id) => id.startsWith("Xenova/"))).toBe(false);
  });

  it("todo modelo do catálogo tem rota de API conhecida", () => {
    for (const model of CHAT_CLOUD_MODELS) {
      expect(getCloudRoute(model.id), model.id).not.toBeNull();
    }
  });

  it("groq/gpt-oss-20b resolve para openai/gpt-oss-20b na Groq", () => {
    vi.stubEnv("GROQ_API_KEY", "chave-de-teste");
    const resolved = resolveCloudModelConfig("groq/gpt-oss-20b");
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.config.model).toBe("openai/gpt-oss-20b");
      expect(resolved.config.baseUrl).toBe("https://api.groq.com/openai/v1");
    }
  });

  it("sem chave, o estado é honesto (missingEnv, sem inventar config)", () => {
    vi.stubEnv("XAI_API_KEY", "");
    vi.stubEnv("MODEL_API_KEY", "");
    const resolved = resolveCloudModelConfig("xai/grok-4.6");
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) expect(resolved.missingEnv).toBe("XAI_API_KEY");
  });

  it("find/isChatCloudModelId só aceitam o catálogo", () => {
    expect(findChatCloudModel("xai/grok-4.6")?.tier).toBe("premium");
    expect(findChatCloudModel("inventado/modelo")).toBeNull();
    expect(findChatCloudModel(null)).toBeNull();
    expect(isChatCloudModelId("groq/gpt-oss-120b")).toBe(true);
    expect(isChatCloudModelId("auto")).toBe(false);
  });
});
