import { describe, expect, it } from "vitest";
import {
  PERSONALIZATION_LIMITS,
  cleanText,
  mergePreferencePatch,
  normalizeStoredPreferences,
  readPersonaSelection,
  resolveActivePersonaId,
  resolveEffectiveAgentIdentity,
  sanitizeActivePersonaId,
  sanitizeAgentAvatar,
  sanitizeAppearance,
  sanitizeChat,
  sanitizePersona,
  sanitizePersonas,
  type AgentPersona,
} from "../personalization";

const persona = (overrides: Record<string, unknown> = {}): AgentPersona =>
  ({
  id: "trabalho",
  name: "Trabalho",
  identity: "operadora focada em entregas",
  personality: "direta",
  avatar: "orbita",
    createdAt: 1_700_000_000_000,
    ...overrides,
  }) as unknown as AgentPersona;

describe("preferências — limpeza de texto", () => {
  it("remove caracteres de controle, zero-width e BOM, e faz trim", () => {
    expect(cleanText("\u0000  Olá\u200B mundo\uFEFF  ", 100)).toBe("Olá mundo");
  });

  it("colapsa espaços em campos de linha única", () => {
    expect(cleanText("a   b\t\tc", 100)).toBe("a b c");
  });

  it("preserva quebras de linha em campos multilinha (sem CRLF)", () => {
    expect(cleanText("linha 1\r\nlinha 2", 100, { multiline: true, maxLines: 5 })).toBe(
      "linha 1\nlinha 2"
    );
  });

  it("trunca no limite pedido", () => {
    expect(cleanText("x".repeat(50), 10)).toBe("x".repeat(10));
  });

  it("devolve null para não-string e texto vazio", () => {
    expect(cleanText(42, 10)).toBeNull();
    expect(cleanText("   ", 10)).toBeNull();
  });
});

describe("personas — sanitização", () => {
  it("normaliza id para minúsculo e aplica defaults seguros", () => {
    const p = sanitizePersona(persona({ id: "Pesquisa", avatar: "https://evil.example/x.png" }));
    expect(p?.id).toBe("pesquisa");
    expect(p?.avatar).toBe("orbe"); // avatar inválido cai no padrão Órbita
  });

  it("exige id slug válido e nome não vazio", () => {
    expect(sanitizePersona(persona({ id: "id com espaço" }))).toBeNull();
    expect(sanitizePersona(persona({ id: "../etc/passwd" }))).toBeNull();
    expect(sanitizePersona(persona({ name: "   " }))).toBeNull();
    expect(sanitizePersona(null)).toBeNull();
  });

  it("trunca identidade e personalidade nos limites", () => {
    const p = sanitizePersona(
      persona({
        identity: "i".repeat(PERSONALIZATION_LIMITS.personaIdentity + 40),
        personality: "p".repeat(PERSONALIZATION_LIMITS.personaPersonality + 40),
      })
    );
    expect(p?.identity.length).toBe(PERSONALIZATION_LIMITS.personaIdentity);
    expect(p?.personality?.length).toBe(PERSONALIZATION_LIMITS.personaPersonality);
  });

  it("personalidade vazia vira null (usa a do perfil base)", () => {
    expect(sanitizePersona(persona({ personality: "  " }))?.personality).toBeNull();
  });

  it("rejeita lista que não é array e lista acima do limite", () => {
    expect(sanitizePersonas("nope").ok).toBe(false);
    const tooMany = Array.from({ length: PERSONALIZATION_LIMITS.maxPersonas + 1 }, (_, i) =>
      persona({ id: `p${i}` })
    );
    const res = sanitizePersonas(tooMany);
    expect(res.ok).toBe(false);
  });

  it("descarta entradas inválidas e remove ids duplicados (primeira vence)", () => {
    const res = sanitizePersonas([
      persona({ id: "a", name: "A" }),
      persona({ id: "a", name: "A duplicada" }),
      { id: "sem-nome" },
      "lixo",
      persona({ id: "b", name: "B" }),
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.map((p) => p.id)).toEqual(["a", "b"]);
    expect(res.value[0].name).toBe("A");
  });

  it("activePersonaId aceita undefined/null/slug e rejeita lixo", () => {
    expect(sanitizeActivePersonaId(undefined)).toEqual({ ok: true, value: undefined });
    expect(sanitizeActivePersonaId(null)).toEqual({ ok: true, value: null });
    expect(sanitizeActivePersonaId("trabalho")).toEqual({ ok: true, value: "trabalho" });
    expect(sanitizeActivePersonaId("Trabalho!").ok).toBe(false);
  });

  it("resolve a ativa apenas se existir na lista", () => {
    const list = [sanitizePersona(persona())!];
    expect(resolveActivePersonaId(list, "trabalho")).toBe("trabalho");
    expect(resolveActivePersonaId(list, "outra")).toBeNull();
    expect(resolveActivePersonaId(undefined, "trabalho")).toBeNull();
  });

  it("avatar do agente só aceita presets", () => {
    expect(sanitizeAgentAvatar("lumen")).toEqual({ ok: true, value: "aurora" }); // legado migra
    expect(sanitizeAgentAvatar("http://x/y.png").ok).toBe(false);
    expect(sanitizeAgentAvatar(null)).toEqual({ ok: true, value: null });
  });
});

describe("chat — sanitização", () => {
  it("aceita saudação, sugestões e display com defaults", () => {
    const res = sanitizeChat({
      greeting: "Oi!",
      suggestions: ["Resumir um documento", "Resumir um documento", "  ", "Planejar a semana"],
      display: { compactMessages: true },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.greeting).toBe("Oi!");
    expect(res.value.suggestions).toEqual(["Resumir um documento", "Planejar a semana"]);
    expect(res.value.display).toEqual({
      showTimestamps: true,
      showSuggestions: true,
      compactMessages: true,
    });
  });

  it("greeting null limpa a saudação personalizada", () => {
    const res = sanitizeChat({ greeting: null });
    expect(res.ok && res.value.greeting).toBeNull();
  });

  it("rejeita mais sugestões que o limite e display não booleano", () => {
    expect(sanitizeChat({ suggestions: ["a", "b", "c", "d", "e"] }).ok).toBe(false);
    expect(sanitizeChat({ display: { showTimestamps: "sim" } }).ok).toBe(false);
    expect(sanitizeChat("nope").ok).toBe(false);
  });

  it("trunca sugestões no limite por item", () => {
    const res = sanitizeChat({ suggestions: ["s".repeat(200)] });
    expect(res.ok && res.value.suggestions[0].length).toBe(PERSONALIZATION_LIMITS.chatSuggestion);
  });
});

describe("aparência — sanitização", () => {
  it("aceita campos independentes", () => {
    expect(sanitizeAppearance({ theme: "light" })).toEqual({ ok: true, value: { theme: "light" } });
    expect(sanitizeAppearance({ accent: "violeta" })).toEqual({
      ok: true,
      value: { accent: "violeta" },
    });
    expect(sanitizeAppearance({ fontScale: "large" })).toEqual({
      ok: true,
      value: { fontScale: "large" },
    });
  });

  it("rejeita valores fora da allowlist (inclusive hex livre)", () => {
    expect(sanitizeAppearance({ theme: "neon" }).ok).toBe(false);
    expect(sanitizeAppearance({ accent: "#ff0000" }).ok).toBe(false);
    expect(sanitizeAppearance({ fontScale: "huge" }).ok).toBe(false);
  });

  it("ignora chaves desconhecidas", () => {
    expect(sanitizeAppearance({ theme: "dark", inject: "x" })).toEqual({
      ok: true,
      value: { theme: "dark" },
    });
  });
});

describe("merge — PATCH parcial não apaga outras preferências", () => {
  const current = {
    notifications: { notifyTasks: false, soundGlobal: "plutao_chime" },
    voice: { enabled: true, speed: 1.2 },
    appearance: { fontScale: "large", theme: "dark" },
    autonomyMode: "elevated",
    onboarding_seen: true,
    personas: [persona()],
    activePersonaId: "trabalho",
    chat: { greeting: "Oi", suggestions: ["a"], display: { compactMessages: true } },
    outroModulo: { flag: 1 },
  };

  it("personas novas preservam notificações, voz e autonomia", () => {
    const merged = mergePreferencePatch(current, {
      personas: [persona({ id: "pesquisa", name: "Pesquisa" })],
    });
    expect(merged.notifications).toEqual(current.notifications);
    expect(merged.voice).toEqual(current.voice);
    expect(merged.autonomyMode).toBe("elevated");
    expect(merged.onboarding_seen).toBe(true);
    expect(merged.outroModulo).toEqual({ flag: 1 });
    expect((merged.personas as Array<{ id: string }>).map((p) => p.id)).toEqual(["pesquisa"]);
    // A ativa sumiu junto com a persona removida — vira null.
    expect(merged.activePersonaId).toBeNull();
  });

  it("aparência mescla por campo (theme não apaga fontScale)", () => {
    const merged = mergePreferencePatch(current, { appearance: { theme: "light" } });
    expect(merged.appearance).toEqual({ fontScale: "large", theme: "light" });
  });

  it("chat mescla display por campo", () => {
    const merged = mergePreferencePatch(current, {
      chat: {
        greeting: "Olá",
        suggestions: ["b"],
        display: { showTimestamps: false, showSuggestions: true, compactMessages: false },
      },
    });
    expect(merged.chat).toEqual({
      greeting: "Olá",
      suggestions: ["b"],
      display: { compactMessages: false, showTimestamps: false, showSuggestions: true },
    });
  });

  it("ativa só é mantida se existir na lista final", () => {
    const keep = mergePreferencePatch(current, { activePersonaId: "trabalho" });
    expect(keep.activePersonaId).toBe("trabalho");
    const drop = mergePreferencePatch(current, { activePersonaId: "fantasma" });
    expect(drop.activePersonaId).toBeNull();
  });
});

describe("normalização da leitura", () => {
  it("limpa personas inválidas gravadas e preserva chaves de outras frentes", () => {
    const normalized = normalizeStoredPreferences({
      personas: [{ id: "ok", name: "Ok" }, { id: "BAD ID", name: "x" }],
      activePersonaId: "inexistente",
      voice: { enabled: true },
      notificacoes: { x: 1 },
    });
    expect((normalized.personas as Array<{ id: string }>).map((p) => p.id)).toEqual(["ok"]);
    expect(normalized.activePersonaId).toBeNull();
    expect(normalized.voice).toEqual({ enabled: true });
    expect(normalized.notificacoes).toEqual({ x: 1 });
  });

  it("remove chat inválido e avatar fora da allowlist", () => {
    const normalized = normalizeStoredPreferences({
      chat: { suggestions: "não é lista" },
      agentAvatar: "https://x/y.png",
    });
    expect(normalized.chat).toBeUndefined();
    expect(normalized.agentAvatar).toBeUndefined();
  });

  it("activePersonaId sem lista vira null", () => {
    expect(normalizeStoredPreferences({ activePersonaId: "x" }).activePersonaId).toBeNull();
  });

  it("readPersonaSelection lê a seleção efetiva", () => {
    const selection = readPersonaSelection({ personas: [persona()], activePersonaId: "trabalho" });
    expect(selection.activePersonaId).toBe("trabalho");
    expect(selection.personas).toHaveLength(1);
  });
});

describe("identidade efetiva", () => {
  const base = { name: "Nix", identity: "operador", personality: "prestativo" };

  it("sem persona ativa devolve o perfil base", () => {
    expect(resolveEffectiveAgentIdentity(base, [sanitizePersona(persona())!], null)).toEqual({
      ...base,
      personaId: null,
      avatar: "orbe", // padrão Órbita sem seleção
    });
  });

  it("persona sobrepõe apenas os campos que define", () => {
    const effective = resolveEffectiveAgentIdentity(
      base,
      [sanitizePersona(persona({ identity: "", personality: null }))!],
      "trabalho"
    );
    expect(effective.name).toBe("Trabalho");
    expect(effective.identity).toBe("operador");
    expect(effective.personality).toBe("prestativo");
    expect(effective.personaId).toBe("trabalho");
    expect(effective.avatar).toBe("orbito"); // legado migra
  });

  it("persona inexistente cai no perfil base", () => {
    expect(resolveEffectiveAgentIdentity(base, [], "x").personaId).toBeNull();
  });
});
