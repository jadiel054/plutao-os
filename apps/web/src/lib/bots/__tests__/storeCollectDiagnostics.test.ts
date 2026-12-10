import { describe, expect, it } from "vitest";
import {
  buildCollectDiagnostic,
  buildScraperCollectDiagnostic,
  countPriceMatches,
  isBlockedByWallUrl,
  looksLikeVerificationPage,
} from "../storeCollectDiagnostics";

const RESULTS_TITLE = "Casa útil barato | Mercado Livre";
const RESULTS_TEXT =
  "Garrafa térmica 1L\nR$ 56,44\nKit 12 potes herméticos\nR$ 101,12\nResultados para casa útil";

describe("Diagnóstico da coleta do Bot Loja", () => {
  it("detecta o muro de verificação pelo título", () => {
    expect(looksLikeVerificationPage("Verificação de segurança", "")).toBe(true);
    expect(looksLikeVerificationPage("Estamos realizando uma verificação de segurança", "")).toBe(
      true
    );
  });

  it("detecta captcha/reCAPTCHA no texto, com ou sem acento", () => {
    expect(looksLikeVerificationPage("", "Confirme que você não é um robô — reCAPTCHA")).toBe(
      true
    );
    expect(looksLikeVerificationPage("", "Nao sou um robo")).toBe(true);
    expect(looksLikeVerificationPage("", "Please verify you are human")).toBe(true);
  });

  it("não marca página normal de resultados como verificação", () => {
    expect(looksLikeVerificationPage(RESULTS_TITLE, RESULTS_TEXT)).toBe(false);
    expect(looksLikeVerificationPage("", "")).toBe(false);
  });

  it("conta ocorrências de preço no texto", () => {
    expect(countPriceMatches(RESULTS_TEXT)).toBe(2);
    expect(countPriceMatches("sem preço aqui")).toBe(0);
    expect(countPriceMatches("R$ 1.299,90 e R$ 49,90")).toBe(2);
  });

  it("monta o diagnóstico com metadados e amostra truncada do texto", () => {
    const diagnostic = buildCollectDiagnostic({
      niche: "casa-util",
      url: "https://lista.mercadolivre.com.br/Casa%20%C3%BAtil%20barato",
      browserEnabled: true,
      navigateOk: true,
      pageTitle: RESULTS_TITLE,
      text: RESULTS_TEXT,
      priceMatches: 2,
    });
    expect(diagnostic).toEqual({
      niche: "casa-util",
      url: "https://lista.mercadolivre.com.br/Casa%20%C3%BAtil%20barato",
      browserEnabled: true,
      navigated: true,
      pageTitle: RESULTS_TITLE,
      textLength: RESULTS_TEXT.length,
      priceMatches: 2,
      looksLikeVerification: false,
      blockedByWall: false,
      textSample:
        "Garrafa térmica 1L R$ 56,44 Kit 12 potes herméticos R$ 101,12 Resultados para casa útil",
    });
    // A amostra existe, tem no máximo 500 caracteres e contém o início do texto.
    expect(diagnostic.textSample).toBeDefined();
    expect(diagnostic.textSample!.length).toBeLessThanOrEqual(500);
    expect(diagnostic.textSample!.startsWith("Garrafa térmica 1L")).toBe(true);
    // O texto completo NÃO vai para o diagnóstico (só a amostra truncada).
    expect("text" in diagnostic).toBe(false);
  });

  it("trunca a amostra a 500 caracteres quando o texto é longo", () => {
    const longText = `INÍCIO ${"produto ".repeat(200)}`;
    const diagnostic = buildCollectDiagnostic({
      niche: "casa-util",
      url: "https://lista.mercadolivre.com.br/Casa%20%C3%BAtil%20barato",
      browserEnabled: true,
      navigateOk: true,
      pageTitle: RESULTS_TITLE,
      text: longText,
      priceMatches: 0,
    });
    expect(diagnostic.textSample).toHaveLength(500);
    expect(diagnostic.textSample!.startsWith("INÍCIO ")).toBe(true);
    expect(diagnostic.textLength).toBe(longText.length);
  });

  it("omite textSample quando o texto é vazio (erro / navegador desabilitado)", () => {
    const onError = buildCollectDiagnostic({
      niche: "beleza",
      url: "https://lista.mercadolivre.com.br/Beleza%20barato",
      browserEnabled: true,
      navigateOk: false,
      pageTitle: "",
      text: "",
      priceMatches: 0,
      error: "Timeout 30000ms exceeded",
    });
    expect("textSample" in onError).toBe(false);

    const disabled = buildCollectDiagnostic({
      niche: "fitness",
      url: "https://lista.mercadolivre.com.br/Fitness%20barato",
      browserEnabled: false,
      navigateOk: false,
      pageTitle: "",
      text: "",
      priceMatches: 0,
      error: "BROWSER_BACKEND_NOT_CONFIGURED",
    });
    expect("textSample" in disabled).toBe(false);
  });

  it("normaliza o whitespace da amostra e só inclui o texto do body", () => {
    const diagnostic = buildCollectDiagnostic({
      niche: "casa-util",
      url: "https://lista.mercadolivre.com.br/Casa%20%C3%BAtil%20barato",
      browserEnabled: true,
      navigateOk: true,
      pageTitle: RESULTS_TITLE,
      text: "Primeira linha\n\n\n   Segunda   linha\t\tTerceira linha",
      priceMatches: 0,
    });
    // Quebras de linha múltiplas e espaços/tabs colapsados para um espaço.
    expect(diagnostic.textSample).toBe("Primeira linha Segunda linha Terceira linha");
    // A amostra vem SOMENTE do texto passado: nada além dele aparece no JSON.
    // (Marcadores fictícios de cookie/segredo — a entrada não os continha.)
    expect(JSON.stringify(diagnostic)).not.toContain("session=abc");
    expect(JSON.stringify(diagnostic)).not.toContain("Authorization: Bearer");
  });

  it("marca verificação e guarda o erro real quando a coleta falha", () => {
    const diagnostic = buildCollectDiagnostic({
      niche: "beleza",
      url: "https://lista.mercadolivre.com.br/Beleza%20barato",
      browserEnabled: true,
      navigateOk: false,
      pageTitle: "Verificação de segurança",
      text: "",
      priceMatches: 0,
      error: "Timeout 30000ms exceeded",
    });
    expect(diagnostic.looksLikeVerification).toBe(true);
    expect(diagnostic.navigated).toBe(false);
    expect(diagnostic.textLength).toBe(0);
    expect(diagnostic.error).toBe("Timeout 30000ms exceeded");
  });

  it("trunca título e erro longos e registra navegador desabilitado", () => {
    const diagnostic = buildCollectDiagnostic({
      niche: "fitness",
      url: "https://lista.mercadolivre.com.br/Fitness%20barato",
      browserEnabled: false,
      navigateOk: false,
      pageTitle: "x".repeat(500),
      text: "",
      priceMatches: 0,
      error: "y".repeat(500),
    });
    expect(diagnostic.pageTitle).toHaveLength(200);
    expect(diagnostic.error).toHaveLength(200);
    expect(diagnostic.browserEnabled).toBe(false);
  });

  it("detecta a parede de verificação pela URL final (run #11)", () => {
    // URL exata da parede para onde o edge do ML responde 302.
    expect(
      isBlockedByWallUrl(
        "https://www.mercadolivre.com.br/captcha/wall/web-risk-verification?go_url=https%3A%2F%2Flista.mercadolivre.com.br%2Fgarrafa&tid=abc123"
      )
    ).toBe(true);
    // Case-insensitive.
    expect(
      isBlockedByWallUrl(
        "https://www.mercadolivre.com.br/CAPTCHA/wall/WEB-RISK-VERIFICATION?go_url=x"
      )
    ).toBe(true);
    // Qualquer URL sob /captcha/ é parede.
    expect(isBlockedByWallUrl("https://www.mercadolivre.com.br/captcha/wall/xyz")).toBe(true);
  });

  it("não marca URL normal de busca nem URL vazia como parede", () => {
    expect(isBlockedByWallUrl("https://lista.mercadolivre.com.br/garrafa-termica")).toBe(false);
    expect(isBlockedByWallUrl("https://www.mercadolivre.com.br/")).toBe(false);
    expect(isBlockedByWallUrl("")).toBe(false);
  });

  it("registra finalUrl e blockedByWall quando a coleta cai na parede", () => {
    const wallUrl =
      "https://www.mercadolivre.com.br/captcha/wall/web-risk-verification?go_url=https%3A%2F%2Flista.mercadolivre.com.br%2Fgarrafa&tid=abc";
    const diagnostic = buildCollectDiagnostic({
      niche: "casa-util",
      url: "https://lista.mercadolivre.com.br/Casa%20%C3%BAtil%20barato",
      browserEnabled: true,
      navigateOk: true,
      pageTitle: "Mercado Libre",
      text: "Mercado Libre - Donde comprar y vender de todo Hubo un error accediendo a esta pagina",
      priceMatches: 0,
      finalUrl: wallUrl,
    });
    expect(diagnostic.finalUrl).toBe(wallUrl);
    expect(diagnostic.blockedByWall).toBe(true);
    // O texto estático da parede NÃO dispara a heurística de marcadores —
    // é a URL final que prova o bloqueio (evidência da run #11).
    expect(diagnostic.looksLikeVerification).toBe(false);
  });

  it("trunca finalUrl a 200 caracteres e marca blockedByWall false em página normal", () => {
    const longUrl = `https://lista.mercadolivre.com.br/${"a".repeat(300)}`;
    const diagnostic = buildCollectDiagnostic({
      niche: "casa-util",
      url: "https://lista.mercadolivre.com.br/Casa%20%C3%BAtil%20barato",
      browserEnabled: true,
      navigateOk: true,
      pageTitle: RESULTS_TITLE,
      text: RESULTS_TEXT,
      priceMatches: 2,
      finalUrl: longUrl,
    });
    expect(diagnostic.finalUrl).toHaveLength(200);
    expect(diagnostic.blockedByWall).toBe(false);
  });

  it("omite finalUrl quando o executor não a devolveu", () => {
    const diagnostic = buildCollectDiagnostic({
      niche: "beleza",
      url: "https://lista.mercadolivre.com.br/Beleza%20barato",
      browserEnabled: true,
      navigateOk: false,
      pageTitle: "",
      text: "",
      priceMatches: 0,
      error: "Timeout 30000ms exceeded",
    });
    expect("finalUrl" in diagnostic).toBe(false);
    expect(diagnostic.blockedByWall).toBe(false);
  });

  it("monta o diagnóstico de uma tentativa do scraper com dados", () => {
    const diagnostic = buildScraperCollectDiagnostic({
      niche: "casa-util",
      url: "http://127.0.0.1:8000/products/search?site=MLB&query=Casa%20%C3%BAtil%20barato",
      httpStatus: 200,
      totalCount: 638,
      collected: 20,
    });
    expect(diagnostic).toEqual({
      niche: "casa-util",
      url: "http://127.0.0.1:8000/products/search?site=MLB&query=Casa%20%C3%BAtil%20barato",
      browserEnabled: true,
      navigated: true,
      pageTitle: "",
      textLength: 0,
      priceMatches: 20,
      looksLikeVerification: false,
      blockedByWall: false,
      source: "scraper",
      scraperTotalCount: 638,
    });
    // O diagnóstico do scraper não carrega texto de página nem amostra.
    expect("textSample" in diagnostic).toBe(false);
  });

  it("monta o diagnóstico de uma tentativa do scraper com erro", () => {
    const diagnostic = buildScraperCollectDiagnostic({
      niche: "beleza",
      url: "http://127.0.0.1:8000/products/search?site=MLB&query=Beleza%20barato",
      httpStatus: 403,
      totalCount: 0,
      collected: 0,
      error: "SCRAPER_HTTP_403",
    });
    expect(diagnostic.navigated).toBe(false);
    expect(diagnostic.source).toBe("scraper");
    expect(diagnostic.error).toBe("SCRAPER_HTTP_403");
    expect("scraperTotalCount" in diagnostic).toBe(false);
  });
});
