import { describe, expect, it } from "vitest";
import { deriveBotToolSummary } from "../toolSummary";

describe("deriveBotToolSummary", () => {
  it("Bot Loja sem allowlist não é 'somente conversa': executor real conta", () => {
    const summary = deriveBotToolSummary({ name: "Bot Loja", handle: "bot-loja", tools: [] });
    expect(summary.onlyConversation).toBe(false);
    expect(summary.count).toBeGreaterThan(0);
    expect(summary.summaryLabel).toBe(`${summary.count} ferramentas`);
    expect(summary.labels).toContain("Coleta Mercado Livre");
    expect(summary.allowlistLabels).toEqual(["Computador (navegador do bot)"]);
  });

  it("bot comum legado tem computador; com computer:off é somente conversa", () => {
    const legado = deriveBotToolSummary({ name: "Revisor", handle: "revisor", tools: [] });
    expect(legado.labels).toContain("Computador (navegador do bot)");
    const summary = deriveBotToolSummary({
      name: "Revisor",
      handle: "revisor",
      tools: ["computer:off"],
    });
    expect(summary.onlyConversation).toBe(true);
    expect(summary.summaryLabel).toBe("Somente conversa");
    expect(summary.count).toBe(0);
  });

  it("allowlist real vira rótulos do catálogo, ids desconhecidos fora", () => {
    const summary = deriveBotToolSummary({
      name: "Dev",
      handle: "dev",
      tools: ["github", "note", "inventada", "computer:off"],
    });
    expect(summary.labels).toEqual(["Notas de trabalho", "GitHub"]);
    expect(summary.summaryLabel).toBe("2 ferramentas");
  });

  it("uma ferramenta não ganha plural nem 'somente conversa' junto", () => {
    const summary = deriveBotToolSummary({ name: "Solo", tools: ["note", "computer:off"] });
    expect(summary.summaryLabel).toBe("1 ferramenta");
    expect(summary.onlyConversation).toBe(false);
  });
});
