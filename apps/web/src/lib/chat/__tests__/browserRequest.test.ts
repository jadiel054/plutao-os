import { describe, expect, it } from "vitest";
import { detectChatBrowserRequest } from "../browserRequest";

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

  it("URL solta sem pedido de ação não dispara", () => {
    expect(detectChatBrowserRequest("o que você acha de https://example.com?")).toBeNull();
    expect(detectChatBrowserRequest("abra o navegador")).toBeNull();
    expect(detectChatBrowserRequest("")).toBeNull();
  });
});
