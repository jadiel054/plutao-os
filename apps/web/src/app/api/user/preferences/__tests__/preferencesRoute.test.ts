import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET, PATCH } from "../route";
import { NextRequest } from "next/server";
import { PRESET_MODELS } from "@plutao/domain";

// Mock do auth session
vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn().mockResolvedValue({ id: "user-123", email: "test@example.com" }),
  AuthError: class AuthError extends Error {},
}));

// Mock do db
const mockUserRecord: {
  id: string;
  preferences: { onboarding_seen?: boolean; notifications?: Record<string, unknown>; appearance?: Record<string, unknown> };
  preferredModel: string | null;
} = {
  id: "user-123",
  preferences: { onboarding_seen: true },
  preferredModel: "groq/gpt-oss-120b",
};

vi.mock("@/lib/db", () => {
  return {
    getDb: () => ({
      select: () => ({
        from: () => ({
          where: () => ({
            limit: vi.fn().mockResolvedValue([mockUserRecord]),
          }),
        }),
      }),
      update: () => ({
        set: (fields: Record<string, unknown>) => {
          if ("preferredModel" in fields) {
            mockUserRecord.preferredModel = fields.preferredModel as string | null;
          }
          if (fields.preferences) {
            mockUserRecord.preferences = fields.preferences as {
              onboarding_seen?: boolean;
              notifications?: Record<string, unknown>;
              appearance?: Record<string, unknown>;
            };
          }
          return {
            where: () => ({
              returning: vi.fn().mockResolvedValue([
                {
                  preferences: mockUserRecord.preferences,
                  preferredModel: mockUserRecord.preferredModel,
                },
              ]),
            }),
          };
        },
      }),
    }),
  };
});

describe("API /api/user/preferences — preferredModel & notifications server-side", () => {
  beforeEach(() => {
    mockUserRecord.preferredModel = "groq/gpt-oss-120b";
    mockUserRecord.preferences = { onboarding_seen: true };
  });

  it("GET retorna preferências e preferredModel gravado", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.preferredModel).toBe("groq/gpt-oss-120b");
    expect(data.preferences).toEqual({ onboarding_seen: true });
  });

  it("PATCH grava preferências de notificação por categoria e sons", async () => {
    const req = new NextRequest("http://localhost/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        notifications: {
          notifyMissions: true,
          notifyTasks: false,
          notifyAlerts: true,
          notifySounds: true,
          soundGlobal: "plutao_chime",
          soundMissions: "mission_complete",
          soundTasks: "task_nudge",
          soundAlerts: "alert_critical",
        },
      }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.preferences.notifications).toEqual({
      notifyMissions: true,
      notifyTasks: false,
      notifyAlerts: true,
      notifySounds: true,
      soundGlobal: "plutao_chime",
      soundMissions: "mission_complete",
      soundTasks: "task_nudge",
      soundAlerts: "alert_critical",
    });
  });

  it("PATCH grava preferredModel quando válido no PRESET_MODELS", async () => {
    const validModel = PRESET_MODELS.find((m) => !m.comingSoon)!.id;
    const req = new NextRequest("http://localhost/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preferredModel: validModel }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.preferredModel).toBe(validModel);
    expect(mockUserRecord.preferredModel).toBe(validModel);
  });

  it("PATCH rejeita preferredModel inexistente com HTTP 400", async () => {
    const req = new NextRequest("http://localhost/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preferredModel: "invalid/non-existent-model-id" }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("Modelo preferido inválido");
  });

  it("PATCH grava a escala de fonte da aparência", async () => {
    const req = new NextRequest("http://localhost/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appearance: { fontScale: "large" } }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.preferences.appearance).toEqual({ fontScale: "large" });
  });

  it("rejeita escala de fonte desconhecida", async () => {
    const req = new NextRequest("http://localhost/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appearance: { fontScale: "huge" } }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(400);
  });

  it("PATCH rejeita preferredModel marcado como comingSoon com HTTP 400", async () => {
    const comingSoonModel = PRESET_MODELS.find((m) => m.comingSoon)?.id ?? "Xenova/Llama-3.2-3B-Instruct-q4";
    const req = new NextRequest("http://localhost/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preferredModel: comingSoonModel }),
    });

    const res = await PATCH(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("Modelo preferido inválido");
  });

  it("PATCH grava esforço válido e rejeita nível inventado", async () => {
    const ok = await PATCH(
      new NextRequest("http://localhost/api/user/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ effort: "alto" }),
      })
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).preferences.effort).toBe("alto");

    const bad = await PATCH(
      new NextRequest("http://localhost/api/user/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ effort: "extra" }),
      })
    );
    expect(bad.status).toBe(400);
  });

  it("PATCH aceita Grok do catálogo do chat e null = Automático", async () => {
    const grok = await PATCH(
      new NextRequest("http://localhost/api/user/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferredModel: "xai/grok-4.6" }),
      })
    );
    expect(grok.status).toBe(200);
    expect((await grok.json()).preferredModel).toBe("xai/grok-4.6");

    const auto = await PATCH(
      new NextRequest("http://localhost/api/user/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferredModel: null }),
      })
    );
    expect(auto.status).toBe(200);
    expect((await auto.json()).preferredModel).toBeNull();
    expect(mockUserRecord.preferredModel).toBeNull();
  });
});
