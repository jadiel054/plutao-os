import { describe, expect, it } from "vitest";
import {
  applyMessageView,
  splitIntoShortBlocks,
  stripMarkdown,
  toPlainText,
} from "../messageView";

const SAMPLE = [
  "# Título",
  "",
  "Texto com **negrito**, *itálico* e `codigo.ts` e um [link](https://exemplo.com).",
  "",
  "- item um",
  "- item dois",
  "",
  "```ts",
  "const a = 1;",
  "```",
  "",
  "> citação",
].join("\n");

describe("stripMarkdown", () => {
  it("remove titulos, negrito, italico, codigo inline e links mantendo o texto", () => {
    const out = stripMarkdown(SAMPLE);
    expect(out).toContain("Título");
    expect(out).not.toContain("#");
    expect(out).not.toContain("**");
    expect(out).not.toContain("`");
    expect(out).toContain("codigo.ts");
    expect(out).toContain("link");
    expect(out).not.toContain("https://exemplo.com");
    expect(out).toContain("const a = 1;");
    expect(out).not.toContain("```");
    expect(out).toContain("item um");
    expect(out).not.toContain("- item");
    expect(out).toContain("citação");
  });

  it("retorna string vazia para conteudo vazio", () => {
    expect(stripMarkdown("   \n\n  ")).toBe("");
  });
});

describe("toPlainText", () => {
  it("junta as linhas de cada paragrafo em texto corrido", () => {
    const out = toPlainText("Primeira linha\nsegunda linha\n\nOutro parágrafo.");
    expect(out).toBe("Primeira linha segunda linha\n\nOutro parágrafo.");
  });
});

describe("splitIntoShortBlocks", () => {
  it("retorna [] para conteudo vazio", () => {
    expect(splitIntoShortBlocks("  ")).toEqual([]);
  });

  it("mantem texto curto em um unico bloco", () => {
    expect(splitIntoShortBlocks("Olá, tudo bem?")).toEqual(["Olá, tudo bem?"]);
  });

  it("divide paragrafo longo em blocos sem cortar frases e sem exceder o limite", () => {
    const sentence = "Esta é uma frase completa com várias palavras. ";
    const long = sentence.repeat(12).trim();
    const blocks = splitIntoShortBlocks(long, 200);
    expect(blocks.length).toBeGreaterThan(1);
    for (const block of blocks) expect(block.length).toBeLessThanOrEqual(200);
    expect(blocks.join(" ")).toBe(long);
  });

  it("nunca parte um bloco de codigo", () => {
    const code = "```ts\n" + "const x = 1;\n".repeat(40) + "```";
    const blocks = splitIntoShortBlocks(`Intro curta.\n\n${code}`, 100);
    expect(blocks).toHaveLength(2);
    expect(blocks[1]).toContain("```ts");
  });
});

describe("applyMessageView", () => {
  it("original devolve o conteudo intacto", () => {
    expect(applyMessageView(SAMPLE, "original")).toBe(SAMPLE);
  });

  it("plain devolve texto simples corrido", () => {
    const out = applyMessageView(SAMPLE, "plain");
    expect(out).not.toContain("**");
    expect(out).not.toContain("#");
    expect(out).toContain("Texto com negrito, itálico e codigo.ts e um link.");
  });

  it("no-markdown remove os marcadores mas preserva a estrutura", () => {
    const out = applyMessageView("## Passo 1\n\n- a\n- b", "no-markdown");
    expect(out).toBe("Passo 1\n\na\nb");
  });

  it("short separa blocos longos com divisoria e mantem texto curto intacto", () => {
    const long = "Primeira frase curta. ".repeat(40).trim();
    const out = applyMessageView(long, "short");
    expect(out).toContain("\n\n---\n\n");
    expect(applyMessageView("Curto.", "short")).toBe("Curto.");
  });
});
