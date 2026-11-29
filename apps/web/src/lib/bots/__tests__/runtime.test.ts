import { describe, expect, it } from "vitest";
import {
  buildDurableBotPrompt,
  parseBotMissionContext,
  runtimeToolsForBot,
  serializeBotMissionContext,
} from "../runtime";

describe("durable bot runtime context", () => {
  const bot = {
    id: "bot-1",
    name: "Analista",
    description: "Analisa dados e entrega evidências.",
    instructions: "Use arquivos do workspace e nunca invente resultados.",
    model: "openai/gpt-4o",
    tools: ["note", "filesystem", "exports", "github", "unknown-tool"],
    knowledge: [{ title: "Padrão", content: "Use métricas verificáveis." }],
    memoryEnabled: false,
  };

  it("persists the human context separately from the profile and only accepts known tools", () => {
    const serialized = serializeBotMissionContext("Analise o relatório anexado.", bot);
    const parsed = parseBotMissionContext(serialized);
    expect(parsed.missionContext).toBe("Analise o relatório anexado.");
    expect(parsed.bot).toMatchObject({
      botId: "bot-1",
      name: "Analista",
      model: "openai/gpt-4o",
      tools: ["note", "filesystem", "exports", "github"],
      memoryEnabled: false,
    });
  });

  it("maps product-level bot tools to runtime tool names with export scope", () => {
    expect(runtimeToolsForBot(["exports", "vercel", "process", "invalid"])).toEqual([
      "process",
      "files.export_pdf",
      "files.export_xlsx",
      "files.export_markdown",
      "files.export_html",
      "vercel",
    ]);
  });

  it("builds an independent specialist prompt without widening enabled tools", () => {
    const parsed = parseBotMissionContext(serializeBotMissionContext(null, bot));
    expect(parsed.bot).not.toBeNull();
    const prompt = buildDurableBotPrompt(parsed.bot!);
    expect(prompt).toContain("Você é Analista");
    expect(prompt).toContain("Não use contexto ou histórico de outras missões");
    expect(prompt).toContain("github");
    expect(prompt).not.toContain("vercel");
  });

  it("fails safely for absent, malformed, and unrelated mission context", () => {
    expect(parseBotMissionContext(null)).toEqual({ missionContext: null, bot: null });
    expect(parseBotMissionContext("uma missão comum")).toEqual({ missionContext: "uma missão comum", bot: null });
    expect(parseBotMissionContext("contexto\n<plutao-bot-runtime:v1>{broken</plutao-bot-runtime>")).toEqual({ missionContext: "contexto", bot: null });
  });
});
