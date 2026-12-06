/**
 * Chat v2 — visualização de mensagem (somente apresentação local).
 *
 * As transformações aqui NUNCA alteram o conteúdo salvo da mensagem:
 * o modo de visualização é um estado por mensagem no componente do chat
 * e pode voltar ao original a qualquer momento. Tudo aqui é função pura
 * e testável (sem acesso a DOM, rede ou estado global).
 */

export type MessageViewMode = "original" | "plain" | "no-markdown" | "short";

export const MESSAGE_VIEW_LABELS: Record<MessageViewMode, string> = {
  original: "Original",
  plain: "Texto simples",
  "no-markdown": "Sem formatação Markdown",
  short: "Blocos curtos",
};

/** Comprimento máximo alvo de cada bloco no modo "short". */
export const SHORT_BLOCK_MAX_CHARS = 500;

/**
 * Remove a formatação Markdown preservando a estrutura (parágrafos e
 * quebras de linha). Blocos de código viram o código puro, sem as cercas.
 */
export function stripMarkdown(content: string): string {
  const normalized = content.replace(/\r\n?/g, "\n");

  const withoutFences = normalized.replace(
    /```[^\n]*\n([\s\S]*?)```/g,
    (_match, code: string) => code.replace(/\n+$/, ""),
  );

  const lines = withoutFences.split("\n").map((line) => {
    let out = line;
    // Imagem ![alt](url) -> alt ; link [texto](url) -> texto
    out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
    out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    // Código inline `x` -> x
    out = out.replace(/`([^`]+)`/g, "$1");
    // Títulos, citações, divisórias e marcadores de lista
    out = out.replace(/^#{1,6}\s+/, "");
    out = out.replace(/^>\s?/, "");
    out = out.replace(/^---+$/, "");
    out = out.replace(/^\s*[-*+]\s+/, "");
    out = out.replace(/^\s*\d+[.)]\s+/, "");
    // Negrito, itálico e tachado
    out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
    out = out.replace(/__([^_]+)__/g, "$1");
    out = out.replace(/~~([^~]+)~~/g, "$1");
    out = out.replace(/(^|[^*\w])\*([^*\n]+)\*/g, "$1$2");
    out = out.replace(/(^|[^_\w])_([^_\n]+)_/g, "$1$2");
    return out.replace(/[ \t]+$/, "");
  });

  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Texto simples corrido: remove o Markdown e junta as linhas de cada
 * parágrafo em frases contínuas (como "Reenviar em texto simples").
 */
export function toPlainText(content: string): string {
  const stripped = stripMarkdown(content);
  return stripped
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.split("\n").map((l) => l.trim()).filter(Boolean).join(" "))
    .filter(Boolean)
    .join("\n\n");
}

/** Divide um parágrafo longo em frases, sem cortar no meio de uma frase. */
function splitParagraphIntoSentences(paragraph: string): string[] {
  const matches = paragraph.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g);
  if (!matches) return [paragraph];
  return matches.map((s) => s.trim()).filter(Boolean);
}

/** Divide um texto longo por palavras (último recurso: frase única gigante). */
function hardSplitByWords(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const blocks: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      blocks.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) blocks.push(current);
  return blocks;
}

/**
 * Divide o conteúdo em blocos mais curtos (máx. `maxChars` cada, quando
 * possível sem cortar frases). Blocos de código (```) nunca são partidos:
 * viram um bloco próprio. Retorna [] para conteúdo vazio.
 */
export function splitIntoShortBlocks(content: string, maxChars = SHORT_BLOCK_MAX_CHARS): string[] {
  const trimmed = content.trim();
  if (!trimmed) return [];

  const paragraphs = trimmed.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const blocks: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.length <= maxChars || paragraph.includes("```")) {
      blocks.push(paragraph);
      continue;
    }
    let current = "";
    for (const sentence of splitParagraphIntoSentences(paragraph)) {
      if (sentence.length > maxChars) {
        if (current) {
          blocks.push(current);
          current = "";
        }
        blocks.push(...hardSplitByWords(sentence, maxChars));
        continue;
      }
      const next = current ? `${current} ${sentence}` : sentence;
      if (next.length > maxChars && current) {
        blocks.push(current);
        current = sentence;
      } else {
        current = next;
      }
    }
    if (current) blocks.push(current);
  }

  return blocks;
}

/**
 * Aplica o modo de visualização e devolve o texto a exibir.
 * - original: conteúdo intacto.
 * - plain: texto simples corrido (sem Markdown, sem estrutura de lista).
 * - no-markdown: sem marcadores Markdown, mas com a estrutura preservada.
 * - short: blocos curtos separados por uma divisória visual (`---`).
 * Modo desconhecido (ex.: estado antigo salvo) volta ao original.
 */
export function applyMessageView(content: string, mode: MessageViewMode): string {
  switch (mode) {
    case "plain":
      return toPlainText(content);
    case "no-markdown":
      return stripMarkdown(content);
    case "short": {
      const blocks = splitIntoShortBlocks(content);
      if (blocks.length <= 1) return content;
      return blocks.join("\n\n---\n\n");
    }
    case "original":
    default:
      return content;
  }
}
