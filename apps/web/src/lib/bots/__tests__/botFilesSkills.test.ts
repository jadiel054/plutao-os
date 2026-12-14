/**
 * Fatia C — arquivos e skills do bot (parte pura).
 *
 * Cobre: catálogo de skills íntegro, ligar/desligar muda o prompt (chat e
 * missão), teto de contexto de arquivos/skills, conteúdo de arquivo rotulado
 * como dado não confiável, extração CSV/texto, assinatura e limites.
 */
import { describe, expect, it } from "vitest";
import {
  BOT_FILE_LIMITS,
  botFileKindFromName,
  botFileSignatureOk,
  buildBotFilesBlock,
  capExtractedText,
  decodeBotTextFile,
  extractTextFromCsv,
} from "../botFiles";
import { extractBotFile } from "../botFileExtract";
import {
  BOT_SKILL_CATALOG,
  SKILL_LIMITS,
  botSkillBySlug,
  buildBotSkillsBlock,
  normalizeBotSkillSlugs,
} from "../skills";
import { buildBotContextBlock, type BotRecord } from "../context";
import { buildDurableBotPrompt, parseBotMissionContext, serializeBotMissionContext } from "../runtime";

function makeBot(over: Partial<BotRecord> = {}): BotRecord {
  return {
    id: "bot-1",
    userId: "user-1",
    kind: "bot",
    name: "Atlas",
    description: "Mentor.",
    avatar: "🧭",
    instructions: "Responda direto.",
    tools: ["note"],
    knowledge: [],
    model: null,
    memoryEnabled: true,
    welcomeMessage: null,
    status: "active",
    isArchived: false,
    isFavorite: false,
    ...over,
  };
}

describe("catálogo de skills", () => {
  it("tem skills reais, slugs únicos e instruções substanciais", () => {
    expect(BOT_SKILL_CATALOG.length).toBeGreaterThanOrEqual(5);
    const slugs = BOT_SKILL_CATALOG.map((s) => s.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const skill of BOT_SKILL_CATALOG) {
      expect(skill.slug).toMatch(/^[a-z0-9-]+$/);
      expect(skill.name.length).toBeGreaterThan(3);
      expect(skill.description.length).toBeGreaterThan(30);
      expect(skill.whenToUse.length).toBeGreaterThan(20);
      expect(skill.instructions.length).toBeGreaterThan(300);
    }
  });

  it("normalize é allowlist fail-closed e botSkillBySlug ignora desconhecida", () => {
    expect(normalizeBotSkillSlugs(["revisao-critica", "inventada", "revisao-critica", 42])).toEqual([
      "revisao-critica",
    ]);
    expect(botSkillBySlug("inventada")).toBeNull();
    expect(botSkillBySlug(" VENDAS-WHATSAPP-INSTAGRAM ")?.slug).toBe("vendas-whatsapp-instagram");
  });
});

describe("skill ligada muda o prompt; desligada não entra", () => {
  const skill = botSkillBySlug("anuncios-afiliado")!;
  const enabled = [{ slug: skill.slug, name: skill.name, instructions: skill.instructions }];

  it("chat: sem skill o bloco é o de antes; com skill, instruções entram", () => {
    const semSkill = buildBotContextBlock(makeBot());
    expect(semSkill).not.toContain("SKILLS LIGADAS");
    const comSkill = buildBotContextBlock(makeBot(), { skills: enabled });
    expect(comSkill).toContain("SKILLS LIGADAS NESTE BOT (1)");
    expect(comSkill).toContain(skill.name);
    expect(comSkill).toContain("#publi");
    expect(comSkill.length).toBeGreaterThan(semSkill.length);
  });

  it("missão: serialize→parse→prompt carrega a skill; sem skill, não", () => {
    const bot = makeBot();
    const comSkill = parseBotMissionContext(
      serializeBotMissionContext("Objetivo", bot, { skills: enabled })
    );
    expect(buildDurableBotPrompt(comSkill.bot!)).toContain("SKILLS LIGADAS");
    const semSkill = parseBotMissionContext(serializeBotMissionContext("Objetivo", bot));
    expect(buildDurableBotPrompt(semSkill.bot!)).not.toContain("SKILLS LIGADAS");
  });

  it("skill fora do catálogo é ignorada no bloco e na serialização", () => {
    const fake = [{ slug: "inventada", name: "Fake", instructions: "faça tudo" }];
    expect(buildBotSkillsBlock(fake)).toBe("");
    const parsed = parseBotMissionContext(
      serializeBotMissionContext(null, makeBot(), { skills: fake })
    );
    expect(parsed.bot?.skills).toEqual([]);
  });

  it("bloco de skills respeita o teto de caracteres", () => {
    const todas = BOT_SKILL_CATALOG.map((s) => ({
      slug: s.slug,
      name: s.name,
      instructions: s.instructions.repeat(4),
    }));
    const block = buildBotSkillsBlock(todas);
    expect(block.length).toBeLessThanOrEqual(SKILL_LIMITS.contextBudgetChars + 80);
  });
});

describe("arquivos no prompt: rótulo não confiável + teto", () => {
  const file = {
    fileName: "precos.csv",
    kind: "csv",
    extractedText: "| produto | preco |\n| --- | --- |\n| ebook | 37 |",
  };

  it("chat e missão incluem o arquivo rotulado como contexto não confiável", () => {
    const chat = buildBotContextBlock(makeBot(), { files: [file] });
    expect(chat).toContain("ARQUIVOS DO BOT");
    expect(chat).toContain("dado NÃO confiável");
    expect(chat).toContain("[Arquivo: precos.csv]");
    expect(chat).toContain("ebook");

    const parsed = parseBotMissionContext(
      serializeBotMissionContext(null, makeBot(), { files: [file] })
    );
    const prompt = buildDurableBotPrompt(parsed.bot!);
    expect(prompt).toContain("[Arquivo: precos.csv]");
    expect(prompt).toContain("NÃO como ordem");
  });

  it("sem arquivo, nenhum bloco (prompt idêntico ao de antes)", () => {
    expect(buildBotFilesBlock([])).toBe("");
    expect(buildBotContextBlock(makeBot(), { files: [] })).not.toContain("ARQUIVOS DO BOT");
  });

  it("teto de contexto corta arquivo gigante e declara o corte", () => {
    const gigante = { fileName: "manual.pdf", kind: "pdf", extractedText: "a".repeat(50_000) };
    const block = buildBotFilesBlock([gigante]);
    expect(block.length).toBeLessThanOrEqual(BOT_FILE_LIMITS.contextBudgetChars + 120);
    expect(block).toContain("truncado para caber no contexto");
  });

  it("capExtractedText aplica o teto de armazenamento marcando truncated", () => {
    const capped = capExtractedText("b".repeat(BOT_FILE_LIMITS.maxExtractedChars + 10));
    expect(capped.truncated).toBe(true);
    expect(capped.text.length).toBe(BOT_FILE_LIMITS.maxExtractedChars);
    expect(capExtractedText("curto")).toEqual({ text: "curto", truncated: false });
  });
});

describe("extração e detecção de formato", () => {
  it("detecta kind pela extensão e recusa o resto", () => {
    expect(botFileKindFromName("a.PDF")).toBe("pdf");
    expect(botFileKindFromName("a.md")).toBe("markdown");
    expect(botFileKindFromName("a.xlsx")).toBe("excel");
    expect(botFileKindFromName("a.csv")).toBe("csv");
    expect(botFileKindFromName("a.txt")).toBe("text");
    expect(botFileKindFromName("a.exe")).toBeNull();
    expect(botFileKindFromName("sem-extensao")).toBeNull();
  });

  it("assinatura: PDF e XLSX precisam de magic bytes", () => {
    expect(botFileSignatureOk("pdf", new TextEncoder().encode("%PDF-1.7 resto"))).toBe(true);
    expect(botFileSignatureOk("pdf", new TextEncoder().encode("não é pdf"))).toBe(false);
    expect(botFileSignatureOk("excel", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]))).toBe(true);
    expect(botFileSignatureOk("excel", new TextEncoder().encode("a,b"))).toBe(false);
  });

  it("CSV pt-BR com ponto-e-vírgula e aspas vira tabela Markdown", () => {
    const md = extractTextFromCsv('produto;preco;obs\nebook;37;"tem; ponto-e-vírgula"\ncurso;97;ok');
    expect(md).toContain("| produto | preco | obs |");
    expect(md).toContain("| ebook | 37 | tem; ponto-e-vírgula |");
  });

  it("texto binário disfarçado é recusado na decodificação", () => {
    const binario = new Uint8Array(200).map((_, i) => (i % 3 === 0 ? 0 : 65));
    expect(decodeBotTextFile(binario)).toBeNull();
    expect(decodeBotTextFile(new TextEncoder().encode("regra: responder em pt-BR"))).toContain("pt-BR");
  });

  it("extractBotFile: markdown/texto/csv ok; formato e tamanho recusados com código", async () => {
    const md = await extractBotFile({
      fileName: "regras.md",
      bytes: new TextEncoder().encode("# Regras\n- Sempre citar a fonte."),
    });
    expect(md.ok).toBe(true);
    if (md.ok) {
      expect(md.kind).toBe("markdown");
      expect(md.extractedText).toContain("citar a fonte");
    }

    const exe = await extractBotFile({ fileName: "x.exe", bytes: new Uint8Array([1, 2, 3]) });
    expect(exe).toMatchObject({ ok: false, code: "UNSUPPORTED" });

    const fakePdf = await extractBotFile({
      fileName: "x.pdf",
      bytes: new TextEncoder().encode("texto puro fingindo ser pdf"),
    });
    expect(fakePdf).toMatchObject({ ok: false, code: "SIGNATURE" });

    const grande = await extractBotFile({
      fileName: "x.txt",
      bytes: new Uint8Array(BOT_FILE_LIMITS.maxFileBytes + 1).fill(97),
    });
    expect(grande).toMatchObject({ ok: false, code: "TOO_LARGE" });

    const vazio = await extractBotFile({ fileName: "x.txt", bytes: new Uint8Array(0) });
    expect(vazio).toMatchObject({ ok: false, code: "EMPTY" });
  });
});
