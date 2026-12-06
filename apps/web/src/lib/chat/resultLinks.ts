/**
 * Chat v2 — links de resultado dentro das operações do agente.
 *
 * Função pura: extrai URLs do texto de saída/entrada de uma tool call
 * (ex.: `html_url` de uma PR criada no GitHub, URL de deploy na Vercel)
 * para renderizá-las como card/ação clicável no chat, sem depender do
 * usuário abrir o detalhe da operação.
 */

export type ResultLink = {
  url: string;
  label: string;
};

const URL_REGEX = /https?:\/\/[^\s)"'\]}>]+/g;
const MAX_LINKS = 3;

function labelForUrl(url: string): string {
  if (/github\.com\/[^/]+\/[^/]+\/pull\/\d+/i.test(url)) return "Abrir pull request";
  if (/github\.com\/[^/]+\/[^/]+\/(issues|actions)\/\d+/i.test(url)) return "Abrir no GitHub";
  if (/github\.com/i.test(url)) return "Abrir no GitHub";
  if (/\.vercel\.app\/?($|[?#])/i.test(url) || /vercel\.com\/[^/]+\/[^/]+\/deployments\//i.test(url)) {
    return "Abrir deploy";
  }
  if (/\/deployments\//i.test(url)) return "Abrir deploy";
  return "Abrir link";
}

/**
 * Extrai até 3 links únicos de `text`, com rótulo por destino.
 * Remove pontuação final grudada na URL (`.`, `,`, `;`, `:`) e ignora
 * texto vazio. A ordem é a de aparição no texto.
 */
export function extractResultLinks(text: string): ResultLink[] {
  if (!text) return [];
  const seen = new Set<string>();
  const links: ResultLink[] = [];
  for (const match of text.matchAll(URL_REGEX)) {
    const url = match[0].replace(/[.,;:]+$/, "");
    if (!url || seen.has(url)) continue;
    seen.add(url);
    links.push({ url, label: labelForUrl(url) });
    if (links.length >= MAX_LINKS) break;
  }
  return links;
}
