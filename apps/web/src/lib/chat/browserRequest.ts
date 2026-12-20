/**
 * Pedido claro de navegador no chat (puro, sem I/O) — Fatia C.
 *
 * Classificador do harness (plano loop/gate/card §4.1/§5): a mensagem
 * do usuário é classificada em pedido novo (com alvo), continuação ou
 * página atual ANTES de qualquer retomada de checkpoint. Regras que
 * as baterias provaram necessárias:
 * - dois sites na frase: vale o ÚLTIMO alvo afirmado, na ordem do
 *   texto — nunca a ordem da lista interna;
 * - negação tem escopo: "não abra o Mercado Livre, abra a Kiwify"
 *   nega o ML e afirma a Kiwify (antes a negação cancelava tudo);
 * - "vai para a Kiwify" é pedido novo com alvo, não retomada do
 *   checkpoint velho; "continue/vai" só retoma sem alvo afirmado;
 * - "quero ver produtos na Kiwify" (sem verbo clássico) executa.
 * Negação sem alvo afirmado nunca dispara — a negação do usuário manda.
 */

const ACTION_VERB =
  /\b(abra|abre|abrir|acesse|acessa|acessar|entre|entra|entrar|visite|visita|visitar|navegue|navega|navegar|veja|verifique|confira|pesquise|busque|procure|leia|mostre|ver|vê|ve|vai|ir)\b/i;
const BROWSER_WORD = /\bnavegador\b/i;
const NEGATED_BROWSER = /\b(n[ãa]o|nunca|sem)\b[^.!?]{0,40}\bnavegador\b/i;
const NEGATION_BEFORE_VERB =
  /\b(n[ãa]o|nunca|sem|nem)\s+(abra|abrir|acesse|acessar|entre|entrar|visite|visitar|navegue|navegar|use|usar|mexa|toque|leia|ler|veja|ver|vai|ir)\b/gi;
const AFFIRMED_VERB =
  /\b(abra|abre|abrir|acesse|acessa|acessar|entre|entra|entrar|visite|visita|visitar|navegue|navega|navegar|veja|verifique|confira|pesquise|busque|procure|leia|mostre|ver|vê|ve|vai|ir)\b/gi;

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
const SITE_TASK_VERB =
  /\b(gere|gerar|cria|crie|criar|publique|publicar|poste|postar|anuncie|anunciar|venda|vender|compre|comprar|baixe|baixar|envie|enviar|atualize|atualizar|edite|editar|exclua|excluir|apague|apagar|cadastre|cadastrar|configure|configurar|verifique|verificar|confira|conferir|consulte|consultar|pegue|pegar|copie|copiar)\b/i;
const WANT_WORD = /\b(quero|queria|preciso|me mostra|me mostra aí)\b/i;

type Mention = { url: string; index: number; taskVerbOk: boolean; isUrl: boolean };

function collectMentions(text: string): Mention[] {
  const mentions: Mention[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    const url = match[0].replace(/[).,;:!?]+$/, "");
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        mentions.push({ url, index: match.index ?? 0, taskVerbOk: false, isUrl: true });
      }
    } catch {
      /* URL inválida não é alvo */
    }
  }
  for (const site of NAMED_SITES) {
    const flags = site.pattern.flags.includes("g") ? site.pattern.flags : `${site.pattern.flags}g`;
    for (const match of text.matchAll(new RegExp(site.pattern.source, flags))) {
      mentions.push({
        url: site.url,
        index: match.index ?? 0,
        taskVerbOk: Boolean(site.taskVerbOk),
        isUrl: false,
      });
    }
  }
  return mentions.sort((a, b) => a.index - b.index);
}

/**
 * Uma menção está negada quando o verbo que a comanda vem negado
 * ("não abra o ML") ou ela vem depois de "nem" sob negação anterior
 * ("não abra o ML nem a Kiwify"). Verbo afirmado depois da negação
 * reabilita o alvo seguinte ("não abra o ML, abra a Kiwify").
 */
function isNegatedMention(text: string, mentionIndex: number): boolean {
  const before = text.slice(0, mentionIndex);
  let lastNegationEnd = -1;
  for (const match of before.matchAll(NEGATION_BEFORE_VERB)) {
    lastNegationEnd = (match.index ?? 0) + match[0].length;
  }
  if (lastNegationEnd < 0) {
    // "não o Mercado Livre" / "sem o ML": negação colada no alvo.
    return /\b(n[ãa]o|nunca|sem|nem)\s+(o|a|os|as|no|na)?\s*$/i.test(before);
  }
  const between = before.slice(lastNegationEnd);
  // Verbo afirmado entre a negação e este alvo = alvo novo afirmado,
  // salvo se o alvo vem grudado num "nem" ("nem a Kiwify").
  if (/\bnem\s+(o|a|os|as)?\s*$/i.test(before)) return true;
  return !AFFIRMED_VERB.test(between);
}

export type BrowserIntent =
  | { kind: "new_request"; url: string }
  | { kind: "continue" }
  | { kind: "current_page" }
  | { kind: "none" };

const CONTINUE_WORD =
  /^\s*(continue|continua|continuar|prossiga|prossegue|segue|seguir|vai|pode continuar|continua aí|continua ai)\b/i;
// Retomada de verdade é a frase de continuar SEM assunto novo:
// "continue falando de futebol" / "vai comprar pão" / "segue o plano
// novo" são pedidos novos — classificar como continue retomava o
// checkpoint parado e contaminava o turno (restos pós-Fatia E).
const CONTINUE_FILLER =
  /^(continue|continua|continuar|prossiga|prossegue|segue|seguir|vai|pode continuar|continua aí|continua ai|aí|ai|por favor|pfv|a tarefa|o objetivo|daí|dai|de onde parou|do ponto onde parou|sem repetir o pedido|login feito|controle devolvido|pronto|ok|beleza|então|entao|e|,|\.|!|\s)+$/i;

export function isBareContinueRequest(text: string): boolean {
  const clean = (text ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!clean || /^n[ãa]o\b/.test(clean)) return false;
  if (!CONTINUE_WORD.test(clean)) return false;
  const words = clean.replace(/[,!.]/g, " ").split(" ").filter(Boolean);
  // Frase curta só de enchimento de retomada; qualquer palavra de
  // conteúdo além disso é assunto novo.
  return words.length <= 8 && CONTINUE_FILLER.test(clean.replace(/,/g, " "));
}
const CURRENT_PAGE =
  /\b(desta|dessa|deste|desse|da|na|nesta|nessa)\s+(p[áa]gina|tela|aba|site)\b|\bp[áa]gina\s+(atual|aberta)\b|\bo que (est[áa]|t[áa])\s+(aberto|na tela)\b|\bqual\s+(p[áa]gina|site|endere[çc]o|url|t[íi]tulo)\b[^.!?]{0,40}\b(aberto|aberta|atual|agora|navegador)\b|\bt[íi]tulo\s+(exato\s+)?(desta|dessa|da)\s+p[áa]gina\b/i;
const READ_VERB =
  /\b(diga|diz|mostre|mostra|leia|l[êe]|veja|verifique|confira|qual|quais|descreva|resume|resuma)\b|\bo que\b/i;

/**
 * Classificação única da mensagem (harness, não modelo): pedido novo
 * com alvo afirmado vence continuação e página atual; continuação só
 * sem alvo; página atual só sem alvo novo.
 */
export function classifyBrowserIntent(text: string): BrowserIntent {
  const clean = (text ?? "").trim();
  if (!clean) return { kind: "none" };

  const mentions = collectMentions(clean);
  const affirmed = mentions.filter((mention) => !isNegatedMention(clean, mention.index));
  const hasVerb =
    ACTION_VERB.test(clean) ||
    LOGIN_WORD.test(clean) ||
    SITE_TASK_VERB.test(clean) ||
    WANT_WORD.test(clean);

  if (affirmed.length > 0 && hasVerb) {
    // Último alvo afirmado no texto manda; URL afirmada e site
    // afirmado competem pela posição, não por tipo.
    const target = affirmed[affirmed.length - 1];
    if (target.isUrl) {
      if (ACTION_VERB.test(clean) || BROWSER_WORD.test(clean) || WANT_WORD.test(clean)) {
        return { kind: "new_request", url: target.url };
      }
    } else if (
      ACTION_VERB.test(clean) ||
      LOGIN_WORD.test(clean) ||
      WANT_WORD.test(clean) ||
      (target.taskVerbOk && SITE_TASK_VERB.test(clean))
    ) {
      return { kind: "new_request", url: target.url };
    }
  }

  // Site fora da lista dito explicitamente ("abra o site da Kabum").
  if (!NEGATED_BROWSER.test(clean) && affirmed.length === mentions.length) {
    const generic =
      clean.match(/\bsite\s+(?:da|do|de)\s+([A-Za-zÀ-ÿ][\wÀ-ÿ-]{2,30})\b/i) ??
      (BROWSER_WORD.test(clean)
        ? clean.match(/\b(?:abra|abre|acesse|acessa|entre|visite)\s+(?:o|a)\s+([A-Za-zÀ-ÿ][\wÀ-ÿ-]{2,30})\b/i)
        : null);
    const name = generic?.[1]?.toLowerCase();
    if (name && !/^(navegador|site|link|p[áa]gina|computador)$/.test(name) && ACTION_VERB.test(clean)) {
      const slug = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return { kind: "new_request", url: `https://www.${slug}.com.br/` };
    }
  }

  if (isBareContinueRequest(clean)) {
    return { kind: "continue" };
  }
  if (
    !mentions.some((mention) => mention.isUrl) &&
    CURRENT_PAGE.test(clean) &&
    READ_VERB.test(clean) &&
    !isNegatedMention(clean, clean.search(CURRENT_PAGE))
  ) {
    return { kind: "current_page" };
  }
  return { kind: "none" };
}

export function detectChatBrowserRequest(text: string): { url: string } | null {
  const intent = classifyBrowserIntent(text);
  return intent.kind === "new_request" ? { url: intent.url } : null;
}

export function detectCurrentPageRequest(text: string): boolean {
  return classifyBrowserIntent(text).kind === "current_page";
}

export function detectContinueRequest(text: string): boolean {
  return classifyBrowserIntent(text).kind === "continue";
}
