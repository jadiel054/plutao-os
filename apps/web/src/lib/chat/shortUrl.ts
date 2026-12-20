/**
 * URL curta para exibição humana (timeline, humanizações, barra do
 * quadro): host + caminho curto, sem query/hash — URL crua longa com
 * token/query estourava a tela e vazava parâmetro na narrativa.
 * Só exibição: nunca reescreve histórico nem o destino real.
 */
export function shortUrlForDisplay(raw: string, maxLength = 56): string {
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    const short = `${parsed.hostname}${path}`;
    if (short.length <= maxLength) return short;
    return `${short.slice(0, Math.max(1, maxLength - 1))}…`;
  } catch {
    return trimmed.length <= maxLength
      ? trimmed
      : `${trimmed.slice(0, Math.max(1, maxLength - 1))}…`;
  }
}

/** Encurta URLs http(s) embutidas num texto de exibição. */
export function shortenUrlsInText(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>()[\]]+/g, (match) => {
    // Pontuação final da frase não faz parte da URL.
    const trailing = match.match(/[.,;:!?]+$/)?.[0] ?? "";
    const url = trailing ? match.slice(0, -trailing.length) : match;
    return `${shortUrlForDisplay(url)}${trailing}`;
  });
}
