import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, PATCH } from "../route";

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn().mockResolvedValue({ id: "user-1", email: "u@example.com" }),
  AuthError: class AuthError extends Error {},
}));

type Prefs = Record<string, unknown>;
const mockUserRecord: { id: string; preferences: Prefs; preferredModel: string | null } = {
  id: "user-1",
  preferences: {},
  preferredModel: null,
};

vi.mock("@/lib/db", () => ({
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
        if (fields.preferences) mockUserRecord.preferences = fields.preferences as Prefs;
        return {
          where: () => ({
            returning: vi.fn().mockResolvedValue([
              { preferences: mockUserRecord.preferences, preferredModel: mockUserRecord.preferredModel },
            ]),
          }),
        };
      },
    }),
  }),
}));

function patchReq(body: unknown) {
  return new NextRequest("http://localhost/api/user/preferences", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const persona = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  identity: "contexto",
  personality: "direta",
  avatar: "nix",
  createdAt: 1,
  ...extra,
});

describe("API /api/user/preferences — personalização (personas/chat/aparência)", () => {
  beforeEach(() => {
    mockUserRecord.preferredModel = null;
    mockUserRecord.preferences = {
      notifications: { notifyTasks: false, soundGlobal: "plutao_chime" },
      voice: { enabled: true, speed: 1.2 },
      appearance: { fontScale: "large", theme: "dark" },
      autonomyMode: "elevated",
    };
  });

  it("grava personas sanitizadas sem apagar notificações/voz", async () => {
    const res = await PATCH(
      patchReq({
        personas: [
          persona("trabalho", "  Trabalho  "),
          persona("TRABALHO", "duplicada"),
          { id: "id inválido", name: "x" },
          persona("pesquisa", "Pesquisa", { identity: "i".repeat(400) }),
        ],
      })
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    const stored = data.preferences.personas as Array<{ id: string; name: string; identity: string }>;
    expect(stored.map((p) => p.id)).toEqual(["trabalho", "pesquisa"]);
    expect(stored[0].name).toBe("Trabalho");
    expect(stored[1].identity.length).toBe(240);
    expect(data.preferences.notifications).toEqual({ notifyTasks: false, soundGlobal: "plutao_chime" });
    expect(data.preferences.voice).toEqual({ enabled: true, speed: 1.2 });
    expect(data.preferences.autonomyMode).toBe("elevated");
  });

  it("rejeita lista de personas acima do limite", async () => {
    const res = await PATCH(
      patchReq({ personas: Array.from({ length: 13 }, (_, i) => persona(`p${i}`, `P${i}`)) })
    );
    expect(res.status).toBe(400);
  });

  it("define a persona ativa quando ela existe", async () => {
    const res = await PATCH(
      patchReq({ personas: [persona("trabalho", "Trabalho")], activePersonaId: "trabalho" })
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.preferences.activePersonaId).toBe("trabalho");
  });

  it("rejeita persona ativa inexistente", async () => {
    const res = await PATCH(patchReq({ activePersonaId: "fantasma" }));
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain("activePersonaId");
  });

  it("limpar a ativa com null e remover personas é permitido", async () => {
    await PATCH(patchReq({ personas: [persona("trabalho", "Trabalho")], activePersonaId: "trabalho" }));
    const res = await PATCH(patchReq({ personas: [], activePersonaId: null }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.preferences.personas).toEqual([]);
    expect(data.preferences.activePersonaId).toBeNull();
  });

  it("chat: grava saudação, sugestões e display com defaults", async () => {
    const res = await PATCH(
      patchReq({
        chat: {
          greeting: "Bom dia!",
          suggestions: ["Planejar", "Planejar", "Pesquisar"],
          display: { compactMessages: true },
        },
      })
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.preferences.chat).toEqual({
      greeting: "Bom dia!",
      suggestions: ["Planejar", "Pesquisar"],
      display: { showTimestamps: true, showSuggestions: true, compactMessages: true },
    });
    // Demais seções intactas.
    expect(data.preferences.notifications).toEqual({ notifyTasks: false, soundGlobal: "plutao_chime" });
  });

  it("chat: rejeita mais de 4 sugestões", async () => {
    const res = await PATCH(patchReq({ chat: { suggestions: ["a", "b", "c", "d", "e"] } }));
    expect(res.status).toBe(400);
  });

  it("aparência: theme não apaga fontScale existente", async () => {
    const res = await PATCH(patchReq({ appearance: { theme: "light", accent: "violeta" } }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.preferences.appearance).toEqual({ fontScale: "large", theme: "light", accent: "violeta" });
  });

  it("aparência: cor de destaque fora da allowlist é recusada", async () => {
    const res = await PATCH(patchReq({ appearance: { accent: "#000000" } }));
    expect(res.status).toBe(400);
  });

  it("agentAvatar inválido é recusado; preset é gravado", async () => {
    const bad = await PATCH(patchReq({ agentAvatar: "https://cdn.example/a.png" }));
    expect(bad.status).toBe(400);
    const ok = await PATCH(patchReq({ agentAvatar: "lumen" }));
    expect(ok.status).toBe(200);
    const data = await ok.json();
    expect(data.preferences.agentAvatar).toBe("aurora"); // legado migra
  });

  it("GET normaliza personas inválidas gravadas sem derrubar outras chaves", async () => {
    mockUserRecord.preferences = {
      personas: [{ id: "ok", name: "Ok" }, { id: "INVÁLIDO", name: "x" }],
      activePersonaId: "desconhecida",
      voice: { enabled: true },
    };
    const res = await GET();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect((data.preferences.personas as Array<{ id: string }>).map((p) => p.id)).toEqual(["ok"]);
    expect(data.preferences.activePersonaId).toBeNull();
    expect(data.preferences.voice).toEqual({ enabled: true });
  });
});
