import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const BOT_ID = "11111111-1111-4111-8111-111111111111";

const mocks = vi.hoisted(() => ({
  user: { id: "u-1" } as { id: string } | null,
  bot: { id: "bot", status: "active", isArchived: false } as
    | { id: string; status: string; isArchived: boolean }
    | null,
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
  mocks.bot = { id: BOT_ID, status: "active", isArchived: false };
  mocks.preferences = {};
  mocks.updates = [];
});

function put(body: unknown) {
  return PUT(
    new NextRequest(`https://plutao.example/api/bots/${BOT_ID}/schedule`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: BOT_ID }) }
  );
}

describe("GET/PUT /api/bots/:id/schedule", () => {
  it("GET sem agenda gravada devolve o padrão desligado 07/13/19", async () => {
    const res = await GET(new NextRequest("https://plutao.example/x"), {
      params: Promise.resolve({ id: BOT_ID }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.schedule).toEqual({
      enabled: false,
      times: ["07:00", "13:00", "19:00"],
      timeZone: "America/Sao_Paulo",
      objective: "",
    });
    expect(body.nextSlot).toBeNull();
  });

  it("PUT liga a agenda e grava só a chave do bot, preservando o resto", async () => {
    mocks.preferences = { voice: { enabled: true } };
    const res = await put({
      enabled: true,
      times: ["07:00", "13:00", "19:00"],
      objective: "Revisar a fila e registrar evidências",
    });
    expect(res.status).toBe(200);
    const saved = mocks.preferences as {
      voice?: unknown;
      botSchedules?: Record<string, { enabled: boolean }>;
    };
    expect(saved.voice).toEqual({ enabled: true });
    expect(saved.botSchedules?.[BOT_ID].enabled).toBe(true);
  });

  it("PUT recusa cadência acima do teto grátis e ligar sem objetivo", async () => {
    expect(
      (await put({ enabled: true, times: ["07:00", "10:00", "13:00", "19:00"], objective: "x y z" }))
        .status
    ).toBe(400);
    expect((await put({ enabled: true, objective: "" })).status).toBe(400);
    expect(mocks.updates).toEqual([]);
  });

  it("bot de outro dono/inexistente é 404; sem sessão é 401", async () => {
    mocks.bot = null;
    expect((await put({ enabled: false })).status).toBe(404);
    mocks.bot = { id: BOT_ID, status: "active", isArchived: false };
    mocks.user = null;
    expect((await put({ enabled: false })).status).toBe(401);
  });

  it("ligar agenda de bot arquivado/inativo é 409, desligar é permitido", async () => {
    mocks.bot = { id: BOT_ID, status: "archived", isArchived: true };
    expect(
      (await put({ enabled: true, objective: "Rodada agendada" })).status
    ).toBe(409);
    expect((await put({ enabled: false })).status).toBe(200);
  });
});
