import { describe, expect, it } from "vitest";
import { CHAT_EXECUTABLE_TOOL_NAMES } from "@plutao/domain";
import {
  defaultLightBotProfile,
  filterLightBotCatalogToolNames,
  lightBotProfileFromPreferences,
  lightBotStepBudgetExceeded,
  lightBotToolIds,
  sanitizeLightBotProfile,
  sanitizeLightBotProfilesMap,
} from "../lightBot";
import { buildDurableBotPrompt, runtimeToolsForBot } from "../runtime";
import {
  mergePreferencePatch,
  normalizeStoredPreferences,
} from "@/lib/preferences/personalization";

const BOT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_BOT_ID = "22222222-2222-4222-8222-222222222222";

describe("perfil leve serverless — sanitização (fail-closed)", () => {
  it("nasce desligado com teto padrão", () => {
    expect(defaultLightBotProfile()).toEqual({ enabled: false, maxSteps: 8 });
    expect(sanitizeLightBotProfile({})).toEqual({
      ok: true,
      value: { enabled: false, maxSteps: 8 },
    });
  });

  it("aceita ligar com teto dentro do limite", () => {
    expect(sanitizeLightBotProfile({ enabled: true, maxSteps: 12 })).toEqual({
      ok: true,
      value: { enabled: true, maxSteps: 12 },
    });
    expect(sanitizeLightBotProfile({ enabled: true, maxSteps: 1 }).ok).toBe(true);
  });

  it("recusa teto fora de 1..12 sem clampar em silêncio", () => {
    for (const maxSteps of [0, 13, 100, 2.5, "8", null]) {
      expect(sanitizeLightBotProfile({ enabled: true, maxSteps }).ok).toBe(false);
    }
  });

  it("recusa tipos errados", () => {
    expect(sanitizeLightBotProfile(null).ok).toBe(false);
    expect(sanitizeLightBotProfile([]).ok).toBe(false);
    expect(sanitizeLightBotProfile({ enabled: "sim" }).ok).toBe(false);
  });

  it("mapa gravado: corrompido some, válido normaliza, id inválido some", () => {
    expect(
      sanitizeLightBotProfilesMap({
        [BOT_ID]: { enabled: true, maxSteps: 5 },
        [OTHER_BOT_ID]: { enabled: true, maxSteps: 99 },
        "nao-e-uuid": { enabled: true, maxSteps: 5 },
      })
    ).toEqual({ [BOT_ID]: { enabled: true, maxSteps: 5 } });
    expect(sanitizeLightBotProfilesMap("lixo")).toEqual({});
  });

  it("perfil a partir das preferências: ausente = desligado", () => {
    expect(lightBotProfileFromPreferences({}, BOT_ID)).toEqual(defaultLightBotProfile());
    expect(lightBotProfileFromPreferences(null, BOT_ID)).toEqual(defaultLightBotProfile());
    expect(
      lightBotProfileFromPreferences(
        { botLightProfiles: { [BOT_ID]: { enabled: true, maxSteps: 3 } } },
        BOT_ID
      )
    ).toEqual({ enabled: true, maxSteps: 3 });
    // Outro bot não herda o perfil.
    expect(
      lightBotProfileFromPreferences(
        { botLightProfiles: { [BOT_ID]: { enabled: true, maxSteps: 3 } } },
        OTHER_BOT_ID
      )
    ).toEqual(defaultLightBotProfile());
  });
});

describe("perfil leve — ferramentas (interseção, nunca adição)", () => {
  it("só note sobrevive; computador/processo/arquivos/conectores somem", () => {
    expect(
      lightBotToolIds(["note", "filesystem", "process", "computer", "github", "exports"])
    ).toEqual(["note"]);
  });

  it("bot sem note fica sem ferramenta — nada é adicionado", () => {
    expect(lightBotToolIds(["filesystem", "github"])).toEqual([]);
    expect(lightBotToolIds(null)).toEqual([]);
    expect(lightBotToolIds("note")).toEqual([]);
  });

  it("runtime leve despacha só note, mesmo com tudo ligado no bot", () => {
    expect(
      runtimeToolsForBot(["note", "filesystem", "process", "github", "exports"], {
        light: true,
      })
    ).toEqual(["note"]);
    // Legado sem computer:off: computador ligado no normal, fora no leve.
    expect(runtimeToolsForBot(["note"], { light: true })).toEqual(["note"]);
    expect(runtimeToolsForBot(["filesystem"], { light: true })).toEqual([]);
  });

  it("regressão: sem perfil leve, runtime continua como antes", () => {
    expect(runtimeToolsForBot(["exports", "vercel", "process", "computer:off"])).toEqual([
      "process",
      "files.export_pdf",
      "files.export_xlsx",
      "files.export_markdown",
      "files.export_html",
      "vercel",
    ]);
    expect(runtimeToolsForBot(["note"])).toContain("computer");
    expect(runtimeToolsForBot(["note"], { light: false })).toContain("computer");
  });

  it("catálogo: bot leve só promete executor-chat (capacidade honesta intacta)", () => {
    const filtered = filterLightBotCatalogToolNames(
      ["system.avatar.set", "system.bots.create", "github.repos.list", "inventada"],
      CHAT_EXECUTABLE_TOOL_NAMES
    );
    expect(filtered).toEqual(["system.avatar.set", "system.bots.create"]);
    expect(CHAT_EXECUTABLE_TOOL_NAMES).toHaveLength(11);
  });
});

describe("perfil leve — teto de passos", () => {
  it("estoura no teto, não antes", () => {
    const profile = { enabled: true, maxSteps: 3 };
    expect(lightBotStepBudgetExceeded(profile, 0)).toBe(false);
    expect(lightBotStepBudgetExceeded(profile, 2)).toBe(false);
    expect(lightBotStepBudgetExceeded(profile, 3)).toBe(true);
    expect(lightBotStepBudgetExceeded(profile, 10)).toBe(true);
  });

  it("contador ausente/corrompido conta como 0; desligado nunca estoura", () => {
    expect(lightBotStepBudgetExceeded({ enabled: true, maxSteps: 1 }, undefined)).toBe(false);
    expect(lightBotStepBudgetExceeded({ enabled: true, maxSteps: 1 }, "x")).toBe(false);
    expect(lightBotStepBudgetExceeded({ enabled: false, maxSteps: 1 }, 999)).toBe(false);
  });
});

describe("perfil leve — prompt e preferências", () => {
  const bot = {
    botId: BOT_ID,
    name: "Leve",
    description: null,
    instructions: "Resuma e registre.",
    model: null,
    tools: ["note", "github", "process"],
    knowledge: [],
    memoryEnabled: true,
  };

  it("prompt leve declara exclusões e teto, sem listar ferramenta fora do perfil", () => {
    const prompt = buildDurableBotPrompt(bot, {
      lightProfile: { enabled: true, maxSteps: 5 },
    });
    expect(prompt).toContain("PERFIL LEVE SERVERLESS ATIVO");
    expect(prompt).toContain("Teto de 5 passos");
    expect(prompt).toContain("FERRAMENTAS AUTORIZADAS NESTA MISSÃO: note.");
    expect(prompt).not.toContain("github,");
  });

  it("regressão: prompt sem perfil leve não menciona o perfil", () => {
    const prompt = buildDurableBotPrompt(bot);
    expect(prompt).not.toContain("PERFIL LEVE");
    expect(prompt).toContain("github");
    const desligado = buildDurableBotPrompt(bot, {
      lightProfile: { enabled: false, maxSteps: 5 },
    });
    expect(desligado).not.toContain("PERFIL LEVE");
    expect(desligado).toContain("github");
  });

  it("preferences: merge por botId preserva outros bots e o resto", () => {
    const base = normalizeStoredPreferences({
      voice: { enabled: true },
      botLightProfiles: { [OTHER_BOT_ID]: { enabled: true, maxSteps: 4 } },
      botSchedules: {
        [BOT_ID]: {
          enabled: true,
          times: ["07:00"],
          timeZone: "America/Sao_Paulo",
          objective: "rodada",
        },
      },
    });
    const merged = mergePreferencePatch(base, {
      botLightProfiles: { [BOT_ID]: { enabled: true, maxSteps: 6 } },
    });
    expect(merged.botLightProfiles).toEqual({
      [OTHER_BOT_ID]: { enabled: true, maxSteps: 4 },
      [BOT_ID]: { enabled: true, maxSteps: 6 },
    });
    expect(merged.voice).toEqual({ enabled: true });
    expect(merged.botSchedules).toBeTruthy();
  });

  it("preferences: perfil corrompido some na leitura sem quebrar o resto", () => {
    const normalized = normalizeStoredPreferences({
      botLightProfiles: { [BOT_ID]: { enabled: true, maxSteps: 999 } },
      voice: { enabled: true },
    });
    expect(normalized.botLightProfiles).toEqual({});
    expect(normalized.voice).toEqual({ enabled: true });
  });
});
