/**
 * Diagnóstico da coleta do Bot Loja v1 (runs #7/#8: collected 0).
 *
 * Contexto: as rodadas destravadas do `browser-worker` terminam Success,
 * loja HTTP 200 e `browserSession: { restored: true, persisted: true }` —
 * a sessão persistente do M2 funciona — mas `collected: 0` nas duas.
 * Antes desta instrumentação, `collectFromBrowser` engolia qualquer erro
 * em silêncio (`catch { return []; }`): o relatório não registrava título
 * da página, tamanho do texto extraído nem o motivo. Sem isso, não dá para
 * distinguir "a página veio vazia" de "o ML mostrou o muro de verificação"
 * de "o navegador nem subiu".
 *
 * Hipótese a provar com evidência (não assumir): o Mercado Livre exibe o
 * muro de verificação de segurança (reCAPTCHA) antes dos resultados para
 * navegador headless com IP de datacenter do GitHub, e a coleta extrai o
 * texto dessa página — sem nenhum preço. Testes no navegador comum
 * mostraram que as duas formas de URL de busca retornam centenas de
 * resultados com preços, então o formato da URL não é o problema.
 *
 * Evidência da run #10 (2026-12-09, após a PR #241): nos 4 nichos,
 * `navigated: true`, `pageTitle: ""`, `textLength: 243` IDÊNTICO,
 * `priceMatches: 0`, `looksLikeVerification: false`. O navegador vê a
 * mesma página mínima em todas as buscas — mas o conteúdo exato dela
 * era desconhecido, porque o diagnóstico capturava só metadados. A
 * Evidência da run #11 (2026-12-09, após a PR #242): o `textSample`
 * idêntico nos 4 nichos é o texto estático da parede de verificação de
 * risco do ML ("Mercado Libre - Donde comprar y vender de todo Hubo un
 * error accediendo a esta pagina... Ir a la página principal"). Teste
 * com curl mostrou o mecanismo: o edge do ML detecta o tráfego de bot
 * e responde 302 para
 * `https://www.mercadolivre.com.br/captcha/wall/web-risk-verification?go_url=...&tid=...`
 * com header `x-is-search-bot: true` — NÃO é captcha visível; é uma
 * parede que roda JS e redireciona de volta ao `go_url` se o navegador
 * parecer humano o bastante. Por isso `looksLikeVerification` era false
 * (o texto estático não contém os marcadores) e a parede não era
 * detectável: o diagnóstico não registrava a URL final após o navigate.
 * Desde a fatia de endurecimento, o diagnóstico inclui `finalUrl` (URL
 * após o navigate, truncada a 200) e `blockedByWall` (true quando a URL
 * final é a parede de verificação).
 *
 * O que este módulo registra por nicho (em `store-run.json`, campo
 * `collectDiagnostics`): título da página, tamanho do texto extraído,
 * se o texto parece página de verificação/captcha (heurística) e o erro
 * real quando houver. Desde a fatia de identificação da página de 243
 * caracteres (run #10), o diagnóstico inclui SOMENTE uma amostra
 * truncada a 500 caracteres do texto do body da página pública de
 * busca (`textSample`, whitespace normalizado) — sem cookies, sem
 * headers de auth, sem conteúdo de páginas logadas. O diagnóstico
 * nunca pode quebrar a rodada: a emissão é best-effort e isolada por
 * try/catch na rota.
 */

/** Um diagnóstico por nicho coletado na rodada. Metadados + SOMENTE uma amostra truncada do texto da página pública de busca — sem cookies, sem segredos. */
export type StoreCollectDiagnostic = {
  /** id do nicho (ex.: "casa-util"). */
  niche: string;
  /** URL de busca pública visitada. */
  url: string;
  /** O backend de navegador estava habilitado no worker? */
  browserEnabled: boolean;
  /** O passo navigate terminou com ok? */
  navigated: boolean;
  /** Título da página após o navigate (truncado a 200 caracteres). */
  pageTitle: string;
  /** Tamanho, em caracteres, do texto extraído do body. */
  textLength: number;
  /** Nº de ocorrências do padrão de preço (R$ 0,00) encontradas no texto. */
  priceMatches: number;
  /** Heurística: título/texto contêm marcadores de verificação/captcha. */
  looksLikeVerification: boolean;
  /**
   * URL final da página após o navigate (após redirects e a espera
   * best-effort), truncada a 200 caracteres. Ausente quando o executor
   * não a devolveu (navegador desabilitado / erro antes do navigate).
   * A parede de verificação é visível AQUI, não no texto: a URL final
   * vira `/captcha/wall/web-risk-verification?...`.
   */
  finalUrl?: string;
  /** A URL final é a parede de verificação do ML (ver isBlockedByWallUrl). */
  blockedByWall: boolean;
  /**
   * Amostra do texto do body (whitespace normalizado, truncada a 500
   * caracteres — ver COLLECT_DIAGNOSTIC_TEXT_SAMPLE_LIMIT). Presente
   * SOMENTE quando a navegação extraiu texto não-vazio; ausente nos
   * caminhos de erro e com o navegador desabilitado. Serve para
   * identificar a página vista (ex.: a página mínima de 243 caracteres
   * da run #10). Nunca inclui cookies, headers de auth ou conteúdo de
   * páginas logadas — a coleta só visita a busca pública.
   */
  textSample?: string;
  /** Erro real do passo ou da execução (mensagem, truncada a 200 caracteres). */
  error?: string;
  /**
   * Origem da coleta que gerou este diagnóstico. Ausente nas entradas
   * antigas (navegador). "scraper" = sidecar omkarcloud (fatia de
   * integração da run #13); "browser" = coleta por navegador.
   */
  source?: "browser" | "scraper";
  /**
   * Total de produtos informado pelo scraper (`count` da resposta).
   * Presente SOMENTE em diagnósticos de scraper com resposta válida.
   */
  scraperTotalCount?: number;
};

/** Teto de caracteres guardados de título/erro no diagnóstico. */
export const COLLECT_DIAGNOSTIC_TEXT_LIMIT = 200;

/** Teto de caracteres da amostra do texto do body (`textSample`). */
export const COLLECT_DIAGNOSTIC_TEXT_SAMPLE_LIMIT = 500;

/** Amostra do texto usada pela heurística (início do body). */
export const COLLECT_DIAGNOSTIC_SAMPLE_LIMIT = 2000;

/**
 * Marcadores de página de verificação/captcha (normalizados: minúsculas,
 * sem acentos). Heurística, não prova: a confirmação vem do título +
 * `textLength`/`priceMatches` juntos — uma página de verificação tem
 * título de verificação, texto curto e zero preços.
 */
export const VERIFICATION_MARKERS = [
  "verificacao de seguranca",
  "captcha",
  "recaptcha",
  "nao sou um robo",
  "are you a robot",
  "verify you are human",
  "verifique que voce e humano",
  "security check",
  "please verify",
  "trafego automatizado",
] as const;

function normalizeForMatch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/**
 * A página parece ser o muro de verificação/captcha? Compara o título e
 * uma amostra do texto contra os marcadores (normalizados). Função pura.
 */
export function looksLikeVerificationPage(pageTitle: string, textSample: string): boolean {
  const haystack = normalizeForMatch(`${pageTitle}\n${textSample}`);
  return VERIFICATION_MARKERS.some((marker) => haystack.includes(marker));
}

/**
 * A URL é a parede de verificação de risco do ML? A parede vive em
 * `/captcha/wall/web-risk-verification` — o edge responde 302 para ela
 * quando detecta tráfego de bot (run #11, header `x-is-search-bot: true`).
 * Função pura, case-insensitive. URL vazia nunca é parede.
 */
export function isBlockedByWallUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.includes("/captcha/") || lower.includes("web-risk-verification");
}

/** Conta as ocorrências do padrão de preço (R$ 0,00) no texto extraído. */
export function countPriceMatches(text: string): number {
  return (text.match(/R\$\s?[\d.]+,\d{2}/g) ?? []).length;
}

/**
 * Monta o diagnóstico de um nicho a partir do que o executor devolveu.
 * Função pura. Inclui SOMENTE uma amostra truncada a 500 caracteres do
 * texto do body (whitespace normalizado), quando o texto é não-vazio —
 * nunca o texto completo, nunca cookies ou segredos. A heurística
 * `looksLikeVerification` continua usando a amostra de 2000 caracteres
 * (COLLECT_DIAGNOSTIC_SAMPLE_LIMIT), sem relação com este limite.
 */
export function buildCollectDiagnostic(input: {
  niche: string;
  url: string;
  browserEnabled: boolean;
  navigateOk: boolean;
  pageTitle: string;
  text: string;
  priceMatches: number;
  /** URL final após o navigate (do executor); ausente quando não devolvida. */
  finalUrl?: string;
  error?: string;
}): StoreCollectDiagnostic {
  const diagnostic: StoreCollectDiagnostic = {
    niche: input.niche,
    url: input.url,
    browserEnabled: input.browserEnabled,
    navigated: input.navigateOk,
    pageTitle: input.pageTitle.slice(0, COLLECT_DIAGNOSTIC_TEXT_LIMIT),
    textLength: input.text.length,
    priceMatches: input.priceMatches,
    looksLikeVerification: looksLikeVerificationPage(
      input.pageTitle,
      input.text.slice(0, COLLECT_DIAGNOSTIC_SAMPLE_LIMIT)
    ),
    blockedByWall: isBlockedByWallUrl(input.finalUrl ?? ""),
  };
  // URL final truncada a 200, SOMENTE quando o executor a devolveu.
  if (input.finalUrl) {
    diagnostic.finalUrl = input.finalUrl.slice(0, COLLECT_DIAGNOSTIC_TEXT_LIMIT);
  }
  // Amostra truncada do texto, SOMENTE quando a navegação extraiu texto
  // não-vazio: nos caminhos de erro e com o navegador desabilitado o
  // campo fica ausente. Normaliza o whitespace (colapsa quebras/espaços
  // múltiplos, trim) antes de truncar a 500 caracteres.
  const normalizedText = input.text.replace(/\s+/g, " ").trim();
  if (normalizedText) {
    diagnostic.textSample = normalizedText.slice(0, COLLECT_DIAGNOSTIC_TEXT_SAMPLE_LIMIT);
  }
  if (input.error) {
    diagnostic.error = input.error.slice(0, COLLECT_DIAGNOSTIC_TEXT_LIMIT);
  }
  return diagnostic;
}

/**
 * Monta o diagnóstico de uma tentativa de coleta via sidecar do scraper
 * (fatia de integração da run #13). Função pura. O scraper devolve JSON
 * estruturado, não página HTML — por isso não há título/texto/amostra:
 * `priceMatches` é o nº de listings com preço devolvidos, `textLength` é
 * 0 e `looksLikeVerification`/`blockedByWall` são false. Em erro (HTTP !=
 * 200, JSON inválido, sidecar fora do ar), `navigated` é false e o erro
 * real vai truncado a 200 caracteres. Nunca inclui cookies ou segredos.
 */
export function buildScraperCollectDiagnostic(input: {
  niche: string;
  url: string;
  httpStatus: number;
  totalCount: number;
  collected: number;
  error?: string;
}): StoreCollectDiagnostic {
  const diagnostic: StoreCollectDiagnostic = {
    niche: input.niche,
    url: input.url,
    browserEnabled: true,
    navigated: input.httpStatus === 200 && !input.error,
    pageTitle: "",
    textLength: 0,
    priceMatches: input.collected,
    looksLikeVerification: false,
    blockedByWall: false,
    source: "scraper",
  };
  if (input.httpStatus === 200 && !input.error) {
    diagnostic.scraperTotalCount = input.totalCount;
  }
  if (input.error) {
    diagnostic.error = input.error.slice(0, COLLECT_DIAGNOSTIC_TEXT_LIMIT);
  }
  return diagnostic;
}
