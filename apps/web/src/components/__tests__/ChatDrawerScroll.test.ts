/**
 * Menu hambúrguer do chat (2026-12-15): rolagem completa no mobile sem
 * "versão para computador" + seções rápidas padrão Kimi.
 *
 * Bug: as seções fixas (novo chat, busca, nav) ficavam fora da área
 * rolável e empurravam o rodapé para fora da tela em altura baixa —
 * o menu ficava preso, sem rolar até o final. Correção: região única
 * rolável no meio (flex-1 + min-h-0 + overflow-y-auto), cabeçalho e
 * rodapé fixos com shrink-0, aside sem estourar a viewport.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

function source(rel: string): string {
  return readFileSync(path.join(process.cwd(), rel), "utf-8");
}

describe("menu hambúrguer do chat", () => {
  const drawer = source("apps/web/src/components/ChatHistoryDrawer.tsx");

  it("região do meio rola até o fim (min-h-0 + overflow + overscroll)", () => {
    expect(drawer).toContain("flex-1 min-h-0 overflow-y-auto overscroll-contain");
    expect(drawer).toContain("max-h-dvh overflow-hidden");
  });

  it("cabeçalho e rodapé fixos, fora da rolagem", () => {
    expect(drawer).toContain("flex shrink-0 items-center justify-between");
    expect(drawer).toContain("shrink-0 border-t border-[var(--border)]");
  });

  it("seções rápidas: ferramentas, tarefas, espaços e conversas", () => {
    for (const title of ["Ferramentas", "Central de tarefas", "Projetos e espaços"]) {
      expect(drawer).toContain(title);
    }
    expect(drawer).toContain("Nova conversa");
    expect(drawer).toContain('href: "/conectores"');
    expect(drawer).toContain('href: "/cockpit"');
    expect(drawer).toContain('href: "/bots"');
  });

  it("chat limpo: topo do chat sem logo ocupando tela", () => {
    const header = source("apps/web/src/components/Header.tsx");
    expect(header).toContain("{!isChat ? (");
    expect(header).not.toContain('size={isChat ? 24 : 28}');
  });
});
