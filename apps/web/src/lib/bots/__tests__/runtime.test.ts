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
    expect(runtimeToolsForBot(["exports", "vercel", "process", "invalid", "computer:off"])).toEqual([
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

describe("memória durável no contexto de missão (integração com runtime)", () => {
  const botComMemoria = {
    id: "bot-mem",
    name: "Analista",
    description: null,
    instructions: "Registre apenas fatos úteis.",
    model: null,
    tools: ["note", "filesystem", "network"],
    knowledge: [],
    memoryEnabled: true,
  };
  const memories = [
    { content: "Cliente prefere relatórios semanais às sextas.", kind: "confirmed" },
    { content: "Planilha de vendas fica em dados/vendas.csv.", kind: "inferred" },
  ];

  it("inclui memórias ativas no contexto quando memoryEnabled=true", () => {
    const parsed = parseBotMissionContext(serializeBotMissionContext("Objetivo", botComMemoria, { memories }));
    expect(parsed.bot?.memories).toHaveLength(2);
    expect(parsed.bot?.memories?.[0]).toMatchObject({
      content: "Cliente prefere relatórios semanais às sextas.",
      kind: "confirmed",
    });
    const prompt = buildDurableBotPrompt(parsed.bot!);
    expect(prompt).toContain("MEMÓRIA DURÁVEL");
    expect(prompt).toContain("relatórios semanais");
  });

  it("memoryEnabled=false exclui memórias do contexto (não usa memória)", () => {
    const parsed = parseBotMissionContext(serializeBotMissionContext("Objetivo", { ...botComMemoria, memoryEnabled: false }, { memories }));
    expect(parsed.bot?.memories ?? []).toHaveLength(0);
    expect(buildDurableBotPrompt(parsed.bot!)).not.toContain("MEMÓRIA DURÁVEL");
  });

  it("orçamento de contexto: memórias são cortadas no limite e normalizadas", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ content: `fato ${i}`, kind: "outro" }));
    const parsed = parseBotMissionContext(serializeBotMissionContext(null, botComMemoria, { memories: many }));
    expect(parsed.bot?.memories).toHaveLength(40);
    expect(parsed.bot?.memories?.every((m) => m.kind === "inferred" || m.kind === "confirmed")).toBe(true);
  });
});

describe("allowlist do bot cobre as novas tools de workspace e memória", () => {
  it("capability filesystem mapeia bots.workspace.*; network mapeia bots.remember", () => {
    expect(runtimeToolsForBot(["filesystem"])).toEqual(
      expect.arrayContaining(["bots.workspace.list", "bots.workspace.read", "bots.workspace.write"])
    );
    expect(runtimeToolsForBot(["network"])).toEqual(expect.arrayContaining(["bots.remember"]));
    // bot sem filesystem/network não ganha as tools
    expect(runtimeToolsForBot(["note"])).not.toContain("bots.workspace.read");
    expect(runtimeToolsForBot(["note"])).not.toContain("bots.remember");
  });
});
