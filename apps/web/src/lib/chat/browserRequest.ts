/**
 * Pedido claro de navegador no chat (puro, sem I/O).
 *
 * "Abra https://example.com e me diga o título" tem que ligar o
 * computador e executar pela mesma rota determinística do balão —
 * antes caía em conversa comum e o modelo respondia que não acessa
 * links externos, com o computador desligado.
 *
 * Só pedido explícito: URL pública + verbo de ação no navegador
 * (ou "no navegador" dito). Negação explícita ("não abra", "sem
 * abrir o navegador") nunca dispara — a negação do usuário manda.
 */
import { extractBrowserRequestUrl } from "./buildRunner";

const ACTION_VERB =
  /\b(abra|abrir|acesse|acessar|entre|entrar|visite|visitar|navegue|navegar|veja|verifique|confira|pesquise|busque|procure|leia|mostre)\b/i;
const BROWSER_WORD = /\bnavegador\b/i;
const NEGATION =
  /\b(n[ãa]o|nunca|sem)\s+(abra|abrir|acesse|acessar|entre|entrar|visite|navegue|navegar|use|usar|mexa|toque)\b/i;
const NEGATED_BROWSER = /\b(n[ãa]o|nunca|sem)\b[^.!?]{0,40}\bnavegador\b/i;

export function detectChatBrowserRequest(text: string): { url: string } | null {
  const clean = (text ?? "").trim();
  if (!clean) return null;
  if (NEGATION.test(clean) || NEGATED_BROWSER.test(clean)) return null;
  const url = extractBrowserRequestUrl(clean);
  if (!url) return null;
  if (!ACTION_VERB.test(clean) && !BROWSER_WORD.test(clean)) return null;
  return { url };
}

const CURRENT_PAGE =
  /\b(desta|dessa|deste|desse|da|na|nesta|nessa)\s+(p[áa]gina|tela|aba|site)\b|\bp[áa]gina\s+(atual|aberta)\b|\bo que (est[áa]|t[áa])\s+(aberto|na tela)\b|\bqual\s+(p[áa]gina|site|endere[çc]o|url|t[íi]tulo)\b[^.!?]{0,40}\b(aberto|aberta|atual|agora|navegador)\b|\bt[íi]tulo\s+(exato\s+)?(desta|dessa|da)\s+p[áa]gina\b/i;
const READ_VERB =
  /\b(diga|diz|mostre|mostra|leia|l[êe]|veja|verifique|confira|qual|quais|descreva|resume|resuma)\b|\bo que\b/i;

/**
 * Pedido sobre a página JÁ ABERTA no navegador do bot, sem URL
 * ("Me diga o título exato desta página"). No chat isso caía em
 * conversa comum e o modelo pedia a URL de uma página que já estava
 * na tela — o inspect determinístico só era acionado pelo balão.
 * Quem chama só roteia para o navegador se houver sessão viva na
 * conversa; sem sessão, segue conversa normal.
 */
export function detectCurrentPageRequest(text: string): boolean {
  const clean = (text ?? "").trim();
  if (!clean) return false;
  if (NEGATION.test(clean) || NEGATED_BROWSER.test(clean)) return false;
  if (extractBrowserRequestUrl(clean)) return false;
  return CURRENT_PAGE.test(clean) && READ_VERB.test(clean);
}
