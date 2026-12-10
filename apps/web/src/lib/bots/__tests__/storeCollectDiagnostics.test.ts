import { describe, expect, it } from "vitest";
import {
  buildCollectDiagnostic,
  countPriceMatches,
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

  it("monta o diagnóstico com metadados e sem o conteúdo do texto", () => {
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
    });
    // O diagnóstico nunca carrega o texto extraído (sem vazar conteúdo da página).
    expect("text" in diagnostic).toBe(false);
    expect(JSON.stringify(diagnostic)).not.toContain("Garrafa térmica");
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
});
