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

  it("compositor pílula de uma linha: + esquerda, campo flex-1, botão único direita", () => {
    // Jadiel, 2026-12-18: pílula baixa de uma linha que cresce só com
    // texto longo (altura automática já existia), sem microfone separado.
    expect(page).toContain("chat-composer relative flex flex-nowrap items-end");
    expect(page).toContain("min-w-0 max-h-[320px] flex-1 resize-none");
    expect(page).not.toContain("basis-full flex-none");
    const composer = page.slice(page.indexOf("chat-composer"));
    expect(composer.indexOf("<ChatAttachMenu")).toBeLessThan(
      composer.indexOf("<ComposerMicButton")
    );
    // Botão único: gravar (vazio) ou enviar/parar — nunca os dois juntos.
    expect(composer).toContain("Botão único à direita");
    expect(composer).not.toContain("<ComposerLiveButton");
  });

  it("ligação por voz no topo, ao lado de nova conversa, sem fingir chamada", () => {
    const top = page.slice(0, page.indexOf("chat-composer"));
    expect(top).toContain('<ComposerLiveButton');
    expect(top).toContain('variant="call"');
    const voice = source("apps/web/src/components/chat/ComposerVoiceButtons.tsx");
    expect(voice).toContain("sem fingir chamada telefônica");
    expect(voice).toContain("Encerrar ligação por voz");
  });

  it("cockpit com respiro no mobile: contagens e fila sem espremer", () => {
    const cockpit = source("apps/web/src/app/(app)/cockpit/page.tsx");
    expect(cockpit).toContain("min-w-0 px-3 py-5");
    expect(cockpit).toContain("break-words text-[11px]");
    const queue = source("apps/web/src/components/CockpitWorkerQueuePanel.tsx");
    expect(queue).toContain("grid grid-cols-3 lg:grid-cols-6");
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
