/**
 * Cortes mobile reportados no aparelho (Jadiel, 2026-12-17): placeholder
 * "Mensagem…" cortado no compositor e seletor de modelos cortando na
 * lateral. Causa: textarea com flex-1 (basis 0) era espremido na mesma
 * linha dos botões em vez de ocupar a linha própria no mobile, e o
 * dropdown do seletor ancorava deslocado (depois do botão de anexo).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

function source(rel: string): string {
  return readFileSync(path.join(process.cwd(), rel), "utf-8");
}

describe("mobile sem corte lateral", () => {
  const page = source("apps/web/src/app/(app)/chat/page.tsx");
  const selector = source("apps/web/src/components/chat/ComposerModelSelector.tsx");

  it("textarea ocupa a linha própria no mobile e volta a flex-1 no desktop", () => {
    expect(page).toContain("basis-full flex-none");
    expect(page).toContain("sm:basis-auto sm:flex-1");
  });

  it("seletor saiu do compositor para o topo, dropdown abre para baixo com teto", () => {
    expect(page.indexOf("<ComposerModelSelector")).toBeLessThan(
      page.indexOf("chat-composer")
    );
    expect(page).toContain('placement="down"');
    expect(selector).toContain("right-0 top-full mt-2");
    expect(selector).toContain("w-[min(24rem,calc(100vw-2rem))]");
  });

  it("pílula do modelo encolhe em tela estreita em vez de estourar a linha", () => {
    expect(selector).toContain("min-w-0 shrink");
    expect(selector).toContain("max-w-[8.5rem]");
    expect(selector).toContain("sm:max-w-[13rem]");
  });

  it("demais menus têm teto de largura na viewport", () => {
    for (const rel of [
      "apps/web/src/components/ChatAttachMenu.tsx",
      "apps/web/src/components/chat/MessageActions.tsx",
      "apps/web/src/components/ModelStatusIndicator.tsx",
    ]) {
      expect(source(rel)).toContain("max-w-[calc(100vw-2rem)]");
    }
  });
});
