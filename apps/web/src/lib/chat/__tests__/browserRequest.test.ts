import { describe, expect, it } from "vitest";
import { detectChatBrowserRequest, detectCurrentPageRequest } from "../browserRequest";

describe("detectChatBrowserRequest", () => {
  it("pedido claro com URL executa no navegador", () => {
    expect(
      detectChatBrowserRequest("Abra https://example.com e me diga o título exato da página")
    ).toEqual({ url: "https://example.com" });
    expect(detectChatBrowserRequest("acesse https://example.org, por favor")).toEqual({
      url: "https://example.org",
    });
    expect(
      detectChatBrowserRequest("https://example.com — veja isso no navegador")
    ).toEqual({ url: "https://example.com" });
  });

  it("negação explícita nunca dispara", () => {
    expect(detectChatBrowserRequest("não abra https://example.com")).toBeNull();
    expect(
      detectChatBrowserRequest("Teste: não abra o navegador, só confirme https://example.com")
    ).toBeNull();
    expect(detectChatBrowserRequest("sem abrir o navegador, o que é https://example.com?")).toBeNull();
  });

  it("site nomeado sem URL dispara (abra o Mercado Livre e faça login)", () => {
    expect(detectChatBrowserRequest("abra o Mercado Livre e faça login")).toEqual({
      url: "https://www.mercadolivre.com.br/",
    });
    expect(detectChatBrowserRequest("entra na Shopee pra mim")).toEqual({
      url: "https://shopee.com.br/",
    });
    expect(detectChatBrowserRequest("o que você acha do Mercado Livre?")).toBeNull();
    expect(detectChatBrowserRequest("não abra o Mercado Livre")).toBeNull();
  });

  it("URL solta sem pedido de ação não dispara", () => {
    expect(detectChatBrowserRequest("o que você acha de https://example.com?")).toBeNull();
    expect(detectChatBrowserRequest("abra o navegador")).toBeNull();
    expect(detectChatBrowserRequest("")).toBeNull();
  });
});

describe("detectCurrentPageRequest", () => {
  it("pedido sobre a página aberta sem URL dispara inspect", () => {
    expect(detectCurrentPageRequest("Me diga o título exato desta página")).toBe(true);
    expect(detectCurrentPageRequest("qual página está aberta agora?")).toBe(true);
    expect(detectCurrentPageRequest("leia a página atual e resuma")).toBe(true);
    expect(detectCurrentPageRequest("o que está aberto no navegador?")).toBe(true);
  });

  it("sem referência à página atual, negação ou com URL não dispara", () => {
    expect(detectCurrentPageRequest("me diga o título de um livro")).toBe(false);
    expect(detectCurrentPageRequest("não leia esta página")).toBe(false);
    expect(detectCurrentPageRequest("abra https://example.com e diga o título desta página")).toBe(false);
    expect(detectCurrentPageRequest("oi, tudo bem?")).toBe(false);
  });
});

describe("site nomeado no chat principal (bateria 2026-12-19)", () => {
  it("Wikipedia por nome executa no navegador do agente", () => {
    expect(detectChatBrowserRequest("Nix, abra a Wikipedia no navegador")).toEqual({
      url: "https://pt.wikipedia.org/",
    });
  });
  it("site fora da lista dito explicitamente também executa", () => {
    expect(detectChatBrowserRequest("abra o site da Kabum no navegador")).toEqual({
      url: "https://www.kabum.com.br/",
    });
  });
});

describe("Fatia C — classificador do harness (frases das baterias)", () => {
  it("R2: negação tem escopo — nega o ML, afirma a Kiwify", () => {
    expect(detectChatBrowserRequest("não abra o Mercado Livre, abra a Kiwify")).toEqual({
      url: "https://kiwify.com.br/",
    });
    expect(detectChatBrowserRequest("não abra o Mercado Livre nem a Kiwify")).toBeNull();
  });
  it("dois sites: vale o último afirmado, na ordem do texto", () => {
    expect(detectChatBrowserRequest("abra a Kiwify, depois o Mercado Livre")?.url).toContain(
      "mercadolivre"
    );
    expect(detectChatBrowserRequest("abra o Mercado Livre, depois a Kiwify")?.url).toContain(
      "kiwify"
    );
  });
  it("R3: vai para X é pedido novo, não retomada do checkpoint velho", async () => {
    const { classifyBrowserIntent, detectContinueRequest } = await import("../browserRequest");
    expect(classifyBrowserIntent("vai para a Kiwify e vê produtos")).toEqual({
      kind: "new_request",
      url: "https://kiwify.com.br/",
    });
    expect(detectContinueRequest("vai para a Kiwify e vê produtos")).toBe(false);
    expect(detectContinueRequest("vai, continua aí")).toBe(true);
  });
  it("R6: quero ver produtos na Kiwify executa sem verbo clássico", () => {
    expect(detectChatBrowserRequest("Quero ver produtos na Kiwify")).toEqual({
      url: "https://kiwify.com.br/",
    });
  });
});

describe("Fatia C — modelo nunca descarta gate sozinho", () => {
  it("stripExplicitNewRequest remove a flag de proposta do modelo", async () => {
    const { stripExplicitNewRequest } = await import("../buildRunner");
    const out = JSON.parse(
      stripExplicitNewRequest(
        JSON.stringify({ kind: "navigate", url: "https://kiwify.com.br/", explicitNewRequest: true })
      )
    ) as Record<string, unknown>;
    expect(out.explicitNewRequest).toBeUndefined();
    expect(out.url).toContain("kiwify");
  });
});
