import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  row: { preferredModel: "groq/llama-3.3-70b-versatile", plan: "caronte" },
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [state.row] }),
      }),
    }),
  }),
}));

import { resolveUserBotCloudModelConfig } from "../resolveUserConfig";

beforeEach(() => {
  vi.unstubAllEnvs();
  state.row = { preferredModel: "groq/llama-3.3-70b-versatile", plan: "caronte" };
});

describe("resolveUserBotCloudModelConfig", () => {
  it("uses the bot's configured model instead of the account preference", async () => {
    vi.stubEnv("OPENAI_API_KEY", "bot-provider-key");
    vi.stubEnv("GROQ_API_KEY", "account-provider-key");

    const result = await resolveUserBotCloudModelConfig("u-1", "openai/gpt-4o");

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.model).toBe("gpt-4o");
    expect(result.source).toBe("bot");
    expect(result.selectedModel).toBe("openai/gpt-4o");
  });

  it("rejects premium bot models when the account plan does not include premium", async () => {
    state.row.plan = "orbita_livre";
    vi.stubEnv("OPENAI_API_KEY", "bot-provider-key");

    const result = await resolveUserBotCloudModelConfig("u-1", "openai/gpt-4o");

    expect(result.ok).toBe(false);
    expect(result.code).toBe("BOT_MODEL_NOT_ALLOWED_BY_PLAN");
  });

  it("does not fall back to the account model when the bot provider key is missing", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("MODEL_API_KEY", "");
    vi.stubEnv("GROQ_API_KEY", "account-provider-key");

    const result = await resolveUserBotCloudModelConfig("u-1", "openai/gpt-4o");

    expect(result.ok).toBe(false);
    expect(result.source).toBe("bot");
    expect(result.selectedModel).toBe("openai/gpt-4o");
    if (!result.ok) expect(result.missingEnv).toBe("OPENAI_API_KEY");
  });

  it("keeps the account preference when a bot has no individual model", async () => {
    vi.stubEnv("GROQ_API_KEY", "account-provider-key");

    const result = await resolveUserBotCloudModelConfig("u-1", null);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.config.model).toBe("llama-3.3-70b-versatile");
    expect(result.source).toBe("account");
    expect(result.selectedModel).toBe("groq/llama-3.3-70b-versatile");
  });
});
