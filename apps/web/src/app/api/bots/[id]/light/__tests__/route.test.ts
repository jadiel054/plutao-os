import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const BOT_ID = "11111111-1111-4111-8111-111111111111";

const mocks = vi.hoisted(() => ({
  user: { id: "u-1" } as { id: string } | null,
  bot: {
    id: "bot",
    status: "active",
    isArchived: false,
    tools: ["note", "github", "process"],
  } as { id: string; status: string; isArchived: boolean; tools: string[] } | null,
  preferences: {} as Record<string, unknown>,
  updates: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: vi.fn(async () => mocks.user),
}));
vi.mock("@/lib/bots/context", () => ({
  loadOwnedBot: vi.fn(async () => mocks.bot),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ preferences: mocks.preferences }],
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          mocks.updates.push(values);
          mocks.preferences = values.preferences as Record<string, unknown>;
        },
      }),
    }),
  }),
}));

import { GET, PUT } from "../route";

afterEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: "u-1" };
  mocks.bot = { id: BOT_ID, status: "active", isArchived: false, tools: ["note", "github", "process"] };
  mocks.preferences = {};
  mocks.updates = [];
});

function put(body: unknown) {
  return PUT(
    new NextRequest(`https://plutao.example/api/bots/${BOT_ID}/light`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: BOT_ID }) }
  );
}

function get() {
  return GET(new NextRequest("https://plutao.example/x"), {
    params: Promise.resolve({ id: BOT_ID }),
  });
}

describe("GET/PUT /api/bots/:id/light", () => {
  it("GET sem perfil gravado devolve desligado com limites honestos", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile).toEqual({ enabled: false, maxSteps: 8 });
    expect(body.effectiveBotToolIds).toBeNull();
    expect(body.limits.excluded).toContain("computador/navegador do bot");
    expect(body.catalogExecutorChatTools).toHaveLength(11);
  });

  it("PUT liga o perfil, grava só a chave do bot e mostra a interseção real", async () => {
    mocks.preferences = { voice: { enabled: true } };
    const res = await put({ enabled: true, maxSteps: 5 });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile).toEqual({ enabled: true, maxSteps: 5 });
    // github/process ligados no bot NÃO sobrevivem ao perfil leve.
    expect(body.effectiveBotToolIds).toEqual(["note"]);
    expect(mocks.preferences.botLightProfiles).toEqual({
      [BOT_ID]: { enabled: true, maxSteps: 5 },
    });
    expect(mocks.preferences.voice).toEqual({ enabled: true });

    const reread = await (await get()).json();
    expect(reread.profile).toEqual({ enabled: true, maxSteps: 5 });
  });

  it("PUT recusa teto acima do limite sem gravar nada", async () => {
    const res = await put({ enabled: true, maxSteps: 50 });
    expect(res.status).toBe(400);
    expect(mocks.updates).toHaveLength(0);
  });

  it("PUT ligar com bot inativo/arquivado recusa 409; desligar sempre pode", async () => {
    mocks.bot = { id: BOT_ID, status: "draft", isArchived: false, tools: [] };
    expect((await put({ enabled: true, maxSteps: 5 })).status).toBe(409);
    expect((await put({ enabled: false, maxSteps: 5 })).status).toBe(200);
  });

  it("sem sessão 401 e bot de outro dono 404", async () => {
    mocks.user = null;
    expect((await get()).status).toBe(401);
    mocks.user = { id: "u-1" };
    mocks.bot = null;
    expect((await get()).status).toBe(404);
    expect((await put({ enabled: true })).status).toBe(404);
  });
});
