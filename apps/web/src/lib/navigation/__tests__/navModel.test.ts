import { describe, expect, it } from "vitest";
import {
  NAV_SHORTCUTS,
  PRIMARY_NAV,
  SEARCHABLE_PAGES,
  SECONDARY_NAV,
  SECONDARY_NAV_GROUPS,
  filterSearchablePages,
  isNavActive,
  normalizeSearchText,
} from "../navModel";

describe("navModel", () => {
  it("nenhuma página principal órfã: primárias + secundárias cobrem o app", () => {
    const hrefs = [...PRIMARY_NAV, ...SECONDARY_NAV].map((item) => item.href);
    for (const expected of [
      "/chat",
      "/bots",
      "/escritorio",
      "/cockpit",
      "/navegador",
      "/conectores",
      "/personalizacao",
      "/modelos",
      "/artemis",
      "/planos",
      "/configuracoes",
    ]) {
      expect(hrefs).toContain(expected);
    }
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("menu Mais agrupado em Trabalho e Conta, sem perder itens", () => {
    expect(SECONDARY_NAV_GROUPS.map((group) => group.title)).toEqual(["Trabalho", "Conta"]);
    expect(SECONDARY_NAV).toHaveLength(6);
  });

  it("todo item principal tem atalho de toque longo", () => {
    for (const item of PRIMARY_NAV) {
      expect(NAV_SHORTCUTS[item.href]?.length).toBeGreaterThan(0);
    }
    expect(NAV_SHORTCUTS["/bots"]?.[0]?.href).toBe("/bots/loja");
  });

  it("isNavActive marca subpágina como ativa sem vazar prefixo", () => {
    expect(isNavActive("/bots/loja", "/bots")).toBe(true);
    expect(isNavActive("/bots", "/bots")).toBe(true);
    expect(isNavActive("/botsx", "/bots")).toBe(false);
    expect(isNavActive("/chat", "/")).toBe(false);
  });

  it("busca de páginas ignora acento e caixa e usa palavras-chave", () => {
    expect(normalizeSearchText("Escritório")).toBe("escritorio");
    expect(filterSearchablePages("escritorio")[0]?.href).toBe("/escritorio");
    expect(filterSearchablePages("kernel")[0]?.href).toBe("/navegador");
    expect(filterSearchablePages("paleta").map((page) => page.href)).toContain("/configuracoes");
    expect(filterSearchablePages("xyz-inexistente")).toHaveLength(0);
  });

  it("busca vazia oferece páginas e respeita o limite", () => {
    expect(filterSearchablePages("")).toHaveLength(6);
    expect(filterSearchablePages("", 3)).toHaveLength(3);
    expect(SEARCHABLE_PAGES.length).toBeGreaterThan(11);
  });
});
