/**
 * Ciclo de vida do bot: duplicação (criação derivada) e diagnóstico dry-run.
 *
 * O "teste" do bot NUNCA executa ferramenta nem chama modelo — é validação de
 * configuração + plano de teste manual. Essa garantia é verificada aqui.
 */

import { describe, expect, it } from "vitest";
import { BOT_LIMITS, DEFAULT_BOT_TOOLS } from "../constants";
import type { BotRecord } from "../context";
import { buildBotDuplicateValues, duplicateBotName } from "../duplicate";
import { diagnoseBot } from "../testPlan";

function makeBot(over: Partial<BotRecord> = {}): BotRecord {
  return {
    id: "bot-1",
    userId: "user-1",
    kind: "bot",
    name: "Atlas",
    description: "Mentor de produto.",
    avatar: "🧭",
    instructions: "Responda como um mentor direto, com passos acionáveis e exemplos curtos.",
    tools: [...DEFAULT_BOT_TOOLS],
    knowledge: [{ id: "kb-1", title: "Preços", content: "Plano base custa R$ 29." }],
    model: null,
    memoryEnabled: true,
    welcomeMessage: "Vamos mapear o problema.",
    status: "active",
    isArchived: false,
    isFavorite: true,
    ...over,
  };
}

describe("duplicação de bot", () => {
  it("gera nome de cópia dentro do limite", () => {
    expect(duplicateBotName("Atlas")).toBe("Atlas (cópia)");
    expect(duplicateBotName("x".repeat(200))).toHaveLength(BOT_LIMITS.name);
    expect(duplicateBotName("   ")).toBe("Bot (cópia)");
  });

  it("copia a configuração inteira para um novo bot ativo do mesmo dono", () => {
    const values = buildBotDuplicateValues(makeBot(), "user-1", {
      now: new Date("2026-11-20T12:00:00Z"),
    });
    expect(values).toMatchObject({
      userId: "user-1",
      kind: "bot",
      name: "Atlas (cópia)",
      description: "Mentor de produto.",
      avatar: "🧭",
      tools: [...DEFAULT_BOT_TOOLS],
      memoryEnabled: true,
      welcomeMessage: "Vamos mapear o problema.",
      status: "active",
      isFavorite: false,
      isArchived: false,
    });
    expect(values.knowledge).toEqual([{ id: "kb-1", title: "Preços", content: "Plano base custa R$ 29." }]);
    expect(values.instructions).toBe(makeBot().instructions);
  });

  it("aceita nome explícito (truncado) e ignora favorito/arquivo do original", () => {
    const values = buildBotDuplicateValues(
      makeBot({ isArchived: true, status: "archived" }),
      "user-2",
      { name: "  Cópia do time  " }
    );
    expect(values.name).toBe("Cópia do time");
    expect(values.userId).toBe("user-2");
    expect(values.isArchived).toBe(false);
    expect(values.status).toBe("active");
  });
});

describe("diagnóstico dry-run do bot", () => {
  it("bot bem configurado passa sem erros e devolve plano de teste", () => {
    const diag = diagnoseBot(makeBot(), { testedAt: "2026-11-20T12:00:00.000Z" });
    expect(diag.ok).toBe(true);
    expect(diag.executedTools).toBe(false);
    expect(diag.testedAt).toBe("2026-11-20T12:00:00.000Z");
    expect(diag.checks.find((c) => c.id === "tools")?.status).toBe("ok");
    expect(diag.checks.find((c) => c.id === "memory")?.status).toBe("ok");
    expect(diag.plan).toHaveLength(5);
    expect(diag.plan[0]).toContain("Atlas");
  });

  it("aponta lacunas de configuração como avisos, não como falha", () => {
    const diag = diagnoseBot(
      makeBot({ description: null, instructions: null, tools: [], knowledge: [], welcomeMessage: null })
    );
    expect(diag.ok).toBe(true);
    const warns = diag.checks.filter((c) => c.status === "warn").map((c) => c.id);
    expect(warns).toEqual(
      expect.arrayContaining(["purpose", "instructions", "tools", "knowledge", "welcome"])
    );
    expect(diag.plan[3]).toContain("ferramenta desabilitada");
  });

  it("bot arquivado é erro explícito", () => {
    const diag = diagnoseBot(makeBot({ isArchived: true, status: "archived" }));
    expect(diag.ok).toBe(false);
    expect(diag.checks.find((c) => c.id === "status")?.status).toBe("error");
  });

  it("modelo fora do catálogo é erro; modelo sem rota no ambiente é aviso", () => {
    const unknown = diagnoseBot(makeBot({ model: "modelo/local" }));
    expect(unknown.ok).toBe(false);

    const unconfigured = diagnoseBot(makeBot({ model: "openai/gpt-4o" }), { modelConfigured: false });
    expect(unconfigured.ok).toBe(true);
    expect(unconfigured.checks.find((c) => c.id === "model")?.status).toBe("warn");
  });

  it("sinaliza orçamento de contexto estourado", () => {
    const diag = diagnoseBot(
      makeBot({
        instructions: "i".repeat(BOT_LIMITS.chatContextChars),
        knowledge: [{ id: "kb-1", title: "T", content: "k".repeat(1000) }],
      })
    );
    expect(diag.checks.find((c) => c.id === "context-budget")?.status).toBe("warn");
  });
});
