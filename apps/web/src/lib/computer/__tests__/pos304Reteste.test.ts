/**
 * Pós-#304: falhas restantes do reteste completo.
 * 1. Modelo não propunha tool e o pedido do balão não executava —
 *    roteamento determinístico extrai a URL explícita do pedido.
 * 3. Evidência contraditória ("Nenhuma ação concluída. Falhou: ...")
 *    e miniatura truncada virando imagem quebrada.
 */
import { describe, expect, it } from "vitest";
import { buildBrowserEvidence } from "../browserEvidence";
import { extractBrowserRequestUrl } from "@/lib/chat/buildRunner";

describe("pós-#304 — execução determinística e evidência", () => {
  it("extrai URL explícita do pedido do balão", () => {
    expect(
      extractBrowserRequestUrl("Abra https://example.com e me diga o título exato da página.")
    ).toBe("https://example.com");
    expect(extractBrowserRequestUrl("abra (https://example.org/pagina).")).toBe(
      "https://example.org/pagina"
    );
    expect(extractBrowserRequestUrl("pesquise o preço deste produto")).toBeNull();
    expect(extractBrowserRequestUrl("abra file:///etc/passwd")).toBeNull();
  });

  it("evidência só com tentativa falha não se contradiz", () => {
    const evidence = buildBrowserEvidence({
      url: "https://example.com/",
      title: null,
      controller: "human",
      actions: [
        { at: 1, kind: "navigate", detail: "abriu https://example.org/", ok: false },
      ],
      result: null,
      thumbnail: null,
    });
    expect(evidence.summary).toContain("Tentativa(s) sem concluir: abriu https://example.org/");
    expect(evidence.summary).not.toContain("Nenhuma ação concluída");
    expect(evidence.summary).not.toContain("Falhou:");
  });

  it("miniatura truncada não entra na evidência", () => {
    const broken = buildBrowserEvidence({
      url: "https://example.com/",
      title: "Example Domain",
      controller: "human",
      actions: [],
      result: null,
      thumbnail: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD",
    });
    expect(broken.thumbnail).toBeNull();
    const ok = buildBrowserEvidence({
      url: "https://example.com/",
      title: "Example Domain",
      controller: "human",
      actions: [],
      result: null,
      thumbnail: "data:image/jpeg;base64,/9j/4AAQ/9k=",
    });
    expect(ok.thumbnail).toBe("data:image/jpeg;base64,/9j/4AAQ/9k=");
  });
});
