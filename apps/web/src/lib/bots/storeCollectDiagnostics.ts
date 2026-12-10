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
 * O que este módulo registra por nicho (em `store-run.json`, campo
 * `collectDiagnostics`): título da página, tamanho do texto extraído,
 * se o texto parece página de verificação/captcha (heurística) e o erro
 * real quando houver. O diagnóstico NUNCA inclui o conteúdo do texto
 * extraído, cookies ou segredos — só metadados — e nunca pode quebrar a
 * rodada: a emissão é best-effort e isolada por try/catch na rota.
 */

/** Um diagnóstico por nicho coletado na rodada. Só metadados — sem texto da página, sem cookies, sem segredos. */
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
  /** Erro real do passo ou da execução (mensagem, truncada a 200 caracteres). */
  error?: string;
};

/** Teto de caracteres guardados de título/erro no diagnóstico. */
export const COLLECT_DIAGNOSTIC_TEXT_LIMIT = 200;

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

/** Conta as ocorrências do padrão de preço (R$ 0,00) no texto extraído. */
export function countPriceMatches(text: string): number {
  return (text.match(/R\$\s?[\d.]+,\d{2}/g) ?? []).length;
}

/**
 * Monta o diagnóstico de um nicho a partir do que o executor devolveu.
 * Função pura; nunca inclui o conteúdo do texto — só metadados.
 */
export function buildCollectDiagnostic(input: {
  niche: string;
  url: string;
  browserEnabled: boolean;
  navigateOk: boolean;
  pageTitle: string;
  text: string;
  priceMatches: number;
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
  };
  if (input.error) {
    diagnostic.error = input.error.slice(0, COLLECT_DIAGNOSTIC_TEXT_LIMIT);
  }
  return diagnostic;
}
