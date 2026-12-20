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
  /\b(abra|abre|abrir|acesse|acessa|acessar|entre|entra|entrar|visite|visita|visitar|navegue|navega|navegar|veja|verifique|confira|pesquise|busque|procure|leia|mostre)\b/i;
const BROWSER_WORD = /\bnavegador\b/i;
const NEGATION =
  /\b(n[ãa]o|nunca|sem)\s+(abra|abrir|acesse|acessar|entre|entrar|visite|navegue|navegar|use|usar|mexa|toque)\b/i;
const NEGATED_BROWSER = /\b(n[ãa]o|nunca|sem)\b[^.!?]{0,40}\bnavegador\b/i;

/**
 * Sites nomeados sem URL ("abra o Mercado Livre e faça login"): o
 * Jadiel pede pelo nome da plataforma, não cola endereço — sem isto o
 * pedido caía em conversa comum e o bot respondia que não consegue
 * abrir navegador nem login, mandando ele fazer manualmente (falha
 * provada no Bot Loja em 2026-12-18). URL é a home oficial; o fluxo
 * de navegador navega, para na tela de login e pede método/card
 * seguro (F5/F6) — Mercado Livre nunca tem sessão logada automatizada.
 */
const NAMED_SITES: Array<{ pattern: RegExp; url: string; taskVerbOk?: boolean }> = [
  { pattern: /\bmercado\s*livre\b/i, url: "https://www.mercadolivre.com.br/", taskVerbOk: true },
  { pattern: /\bshopee\b/i, url: "https://shopee.com.br/", taskVerbOk: true },
  { pattern: /\btiktok\s*shop\b|\btiktok\b/i, url: "https://www.tiktok.com/", taskVerbOk: true },
  { pattern: /\bkiwify\b/i, url: "https://kiwify.com.br/", taskVerbOk: true },
  { pattern: /\bcakto\b/i, url: "https://cakto.com.br/", taskVerbOk: true },
  { pattern: /\bamazon\b/i, url: "https://www.amazon.com.br/", taskVerbOk: true },
  { pattern: /\byoutube\b/i, url: "https://www.youtube.com/" },
  { pattern: /\binstagram\b/i, url: "https://www.instagram.com/" },
  { pattern: /\bwikip[ée]dia\b/i, url: "https://pt.wikipedia.org/" },
  { pattern: /\bgoogle\b/i, url: "https://www.google.com.br/" },
  { pattern: /\bgithub\b/i, url: "https://github.com/" },
  { pattern: /\bvercel\b/i, url: "https://vercel.com/" },
  { pattern: /\bnotion\b/i, url: "https://www.notion.so/" },
  { pattern: /\bhotmart\b/i, url: "https://hotmart.com/pt-br", taskVerbOk: true },
  { pattern: /\bwhatsapp\b/i, url: "https://web.whatsapp.com/" },
];
const LOGIN_WORD = /\b(login|logar|logue|entrar na conta|acessar a conta|minha conta)\b/i;
/** Tarefa no site nomeado ("gere o link de afiliado no Mercado Livre",
 * "publique na Shopee"): também é fluxo de navegador completo, não
 * conversa — sem isto o bot respondia texto e mandava fazer manual. */
const SITE_TASK_VERB =
  /\b(gere|gerar|cria|crie|criar|publique|publicar|poste|postar|anuncie|anunciar|venda|vender|compre|comprar|baixe|baixar|envie|enviar|atualize|atualizar|edite|editar|exclua|excluir|apague|apagar|cadastre|cadastrar|configure|configurar|verifique|verificar|confira|conferir|consulte|consultar|pegue|pegar|copie|copiar)\b/i;

export function detectChatBrowserRequest(text: string): { url: string } | null {
  const clean = (text ?? "").trim();
  if (!clean) return null;
  if (NEGATION.test(clean) || NEGATED_BROWSER.test(clean)) return null;
  const url = extractBrowserRequestUrl(clean);
  if (url) {
    if (!ACTION_VERB.test(clean) && !BROWSER_WORD.test(clean)) return null;
    return { url };
  }
  if (!ACTION_VERB.test(clean) && !LOGIN_WORD.test(clean) && !SITE_TASK_VERB.test(clean)) return null;
  const site = NAMED_SITES.find((entry) => entry.pattern.test(clean));
  if (site && (ACTION_VERB.test(clean) || LOGIN_WORD.test(clean) || site.taskVerbOk)) {
    return { url: site.url };
  }
  // Site nomeado fora da lista, dito explicitamente ("abra o site da
  // Wikipedia", "abra a Wikipedia no navegador"): executa no
  // computador do agente em vez de cair no modelo que navega o
  // usuário para /navegador (falha da bateria 2026-12-19).
  const generic =
    clean.match(/\bsite\s+(?:da|do|de)\s+([A-Za-zÀ-ÿ][\wÀ-ÿ-]{2,30})\b/i) ??
    (BROWSER_WORD.test(clean)
      ? clean.match(/\b(?:abra|abre|acesse|acessa|entre|visite)\s+(?:o|a)\s+([A-Za-zÀ-ÿ][\wÀ-ÿ-]{2,30})\b/i)
      : null);
  const name = generic?.[1]?.toLowerCase();
  if (name && !/^(navegador|site|link|p[áa]gina|computador)$/.test(name)) {
    const slug = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    return { url: `https://www.${slug}.com.br/` };
  }
  return null;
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

const CONTINUE_WORD =
  /^\s*(continue|continua|continuar|prossiga|prossegue|segue|seguir|vai|pode continuar|continua aí|continua ai)\b/i;

/**
 * "Continue/prossiga" após login ou devolução: retoma a tarefa do
 * checkpoint sem o usuário repetir o pedido. Quem chama só retoma se
 * houver checkpoint/sessão; sem isso, conversa normal.
 */
export function detectContinueRequest(text: string): boolean {
  const clean = (text ?? "").trim();
  if (!clean || NEGATION.test(clean)) return false;
  return CONTINUE_WORD.test(clean);
}
