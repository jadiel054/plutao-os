/**
 * Topo do chat limpo (pedido do Jadiel, 2026-12-16, prints Plutão × Kimi):
 * sem menu "J", sem pílula AUTO, sem barra MODELO — seletor de modelo +
 * esforço junto do "+" do compositor, nova conversa em balão com + dentro
 * ao lado do hambúrguer e faixa do bot discreta.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function source(rel: string): string {
  return readFileSync(path.join(process.cwd(), rel), "utf-8");
}

describe("topo do chat limpo", () => {
  const header = source("apps/web/src/components/Header.tsx");
  const drawer = source("apps/web/src/components/ChatHistoryDrawer.tsx");
  const page = source("apps/web/src/app/(app)/chat/page.tsx");
  const selector = source("apps/web/src/components/chat/ComposerModelSelector.tsx");
  const botSelector = source("apps/web/src/components/chat/BotSelector.tsx");

  it("chat e /navegador sem menu do usuário (J) e sem pílula AUTO; fora ficam", () => {
    expect(header).toContain('const cleanTop = isChat || pathname === "/navegador"');
    expect(header).toContain("{!cleanTop ? (\n              <UserMenu");
    expect(header).toContain("{!cleanTop ? (\n            <button");
    expect(header).toContain('title="Modo de operação (Online / Híbrido / Offline)"');
  });

  it("nova conversa é balão com + dentro, ao lado do menu — não + solto", () => {
    expect(header).toContain("Balão de conversa com + dentro");
    expect(header).toContain('aria-label="Nova conversa"');
    // Balão do outro lado (direita), perto do seletor de modelo
    // (Jadiel, 2026-12-17): esquerda fica só o hambúrguer.
    expect(header).toContain("{isChat ? chatTopActions : null}");
  });

  it("nada essencial se perdeu: Modo de IA e Sair moram no drawer", () => {
    expect(drawer).toContain("Modo de IA");
    expect(drawer).toContain("Sair da conta");
    expect(drawer).toContain("MODE_CONTROL_EVENT");
    expect(header).toContain("MODE_CONTROL_EVENT");
    expect(drawer).toContain('href="/configuracoes"');
  });

  it("sem barra MODELO/Nuvem·AUTO encolhendo o chat", () => {
    expect(page).not.toContain("ChatModelDisclosure");
    expect(page).not.toContain("Nuvem · AUTO");
    expect(
      existsSync(path.join(process.cwd(), "apps/web/src/components/ChatModelDisclosure.tsx"))
    ).toBe(false);
  });

  it("seletor de modelo+esforço no topo (fora do compositor), envio leva os dois", () => {
    const selectorAt = page.indexOf("<ComposerModelSelector");
    const composerAt = page.indexOf("chat-composer");
    expect(selectorAt).toBeGreaterThan(-1);
    expect(selectorAt).toBeLessThan(composerAt);
    expect(page).toContain('placement="down"');
    expect(page).toContain("modelId: selectedCloudModelId");
    expect(page).toContain("effort,");
    expect(page).toContain('fetch("/api/model/catalog"');
  });

  it("seletor lista catálogo real com estado honesto e 4 esforços", () => {
    expect(selector).toContain("CHAT_CLOUD_MODELS.map");
    expect(selector).toContain("sem chave no servidor");
    expect(selector).toContain("não liberado no seu plano");
    expect(selector).toContain("EFFORT_LEVELS.map");
    expect(selector).toContain("Automático");
    expect(selector).toContain("Neste aparelho");
  });

  it("faixa do bot discreta: sem borda pesada nem rótulo BOT gritando", () => {
    expect(botSelector).not.toContain("border-b border-[var(--border)]/60");
    expect(botSelector).not.toContain(">Bot</span>");
    expect(botSelector).toContain("aria-label={`Bot da conversa:");
  });

  it("não regrediu: avatar flutuante, card do navegador, mic→seta", () => {
    expect(page).toContain("<FloatingAgentPresence");
    expect(page).toContain("<BrowserSessionCard");
    expect(page).toContain("<ComposerMicButton");
    expect(page).toContain("<SendMessageButton");
    expect(page).toContain("<ComposerLiveButton");
  });
});
