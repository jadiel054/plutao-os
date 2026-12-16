import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../route";
import * as sessionModule from "@/lib/auth/session";

vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: vi
            .fn()
            .mockResolvedValue([{ plan: "orbita_livre", preferredModel: "xai/grok-4.6" }]),
        }),
      }),
    }),
  }),
}));

const ENV_KEYS = [
  "GROQ_API_KEY",
  "MODEL_API_KEY",
  "MODEL_PROVIDER",
  "MODEL_NAME",
  "MODEL_BASE_URL",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "XAI_API_KEY",
] as const;

describe("GET /api/model/catalog — estado honesto por modelo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of ENV_KEYS) vi.stubEnv(key, "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("401 sem sessão nem convidado", async () => {
    vi.spyOn(sessionModule, "getAuthOrGuestUser").mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("lista todos os modelos; sem chave = configured false + missingEnv", async () => {
    vi.spyOn(sessionModule, "getAuthOrGuestUser").mockResolvedValue({
      id: "user-1",
      email: "a@b.c",
      name: null,
      avatarUrl: null,
      isGuest: false,
    });
    const res = await GET();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.auto.configured).toBe(false);
    expect(data.preferredModel).toBe("xai/grok-4.6");
    const ids = data.models.map((m: { id: string }) => m.id);
    expect(ids).toContain("groq/gpt-oss-20b");
    expect(ids).toContain("groq/gpt-oss-120b");
    expect(ids).toContain("xai/grok-4.6");
    expect(ids).toContain("gemini/gemini-3.1-flash-lite");
    const grok = data.models.find((m: { id: string }) => m.id === "xai/grok-4.6");
    expect(grok.configured).toBe(false);
    expect(grok.missingEnv).toBe("XAI_API_KEY");
    // Plano gratuito: premium fora, economy dentro.
    expect(grok.planAllowed).toBe(false);
    const oss = data.models.find((m: { id: string }) => m.id === "groq/gpt-oss-120b");
    expect(oss.planAllowed).toBe(true);
    // Nenhuma chave vaza na resposta.
    expect(JSON.stringify(data)).not.toContain("apiKey");
  });

  it("com chave Groq, gpt-oss 20b/120b ficam configurados", async () => {
    vi.stubEnv("GROQ_API_KEY", "chave-de-teste");
    vi.spyOn(sessionModule, "getAuthOrGuestUser").mockResolvedValue({
      id: "guest-1",
      email: "guest@plutao.ai",
      name: "Convidado",
      avatarUrl: null,
      isGuest: true,
    });
    const res = await GET();
    const data = await res.json();
    for (const id of ["groq/gpt-oss-20b", "groq/gpt-oss-120b"]) {
      const model = data.models.find((m: { id: string }) => m.id === id);
      expect(model.configured, id).toBe(true);
      expect(model.missingEnv).toBeNull();
    }
    expect(data.preferredModel).toBeNull();
  });
});
