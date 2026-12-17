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
