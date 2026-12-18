// @vitest-environment jsdom
/**
 * F3 do teste de fogo — abas Computador e Cofre no espaço do bot.
 * Computador aponta para a sala real no Escritório; Cofre declara que
 * chega numa próxima etapa, sem campo de senha fingido. Barra de abas
 * com rolagem horizontal e alvo de toque de pelo menos 44px.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BOT_ENVIRONMENT_TABS, BotEnvironment } from "@/components/bots/BotEnvironment";
import type { BotDetail } from "@/lib/bots/client";

(globalThis as unknown as { React: typeof React }).React = React;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const bot: BotDetail = {
  id: "bot-9",
  name: "Atlas",
  description: "cuidar da loja",
  avatar: null,
  avatarUrl: null,
  handle: "atlas.plutao.internal",
  autonomyLevel: "standard",
  tools: ["note", "filesystem", "exports"],
  model: null,
  memoryEnabled: true,
  welcomeMessage: null,
  isFavorite: false,
  isArchived: false,
  status: "active",
  instructions: null,
  knowledge: [],
  kind: "bot",
};

function renderEnvironment() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: {
          availability: "available",
          runningMissions: 0,
          completedMissions: 0,
          failedMissions: 0,
          totalMissions: 0,
          lastReport: null,
        },
        tasks: [],
        messages: [],
        files: [],
        conversations: [],
        connectors: [],
      }),
    }))
  );
  return render(<BotEnvironment bot={bot} onBotChanged={() => undefined} notify={() => undefined} />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BotEnvironment — abas Computador e Cofre (F3)", () => {
  it("tem as 10 abas em ordem sensata, com Computador e Cofre", () => {
    expect(BOT_ENVIRONMENT_TABS.map((tab) => tab.label)).toEqual([
      "Visão geral",
      "Chat",
      "Tarefas",
      "Computador",
      "Workspace",
      "Memória",
      "Cofre",
      "Comunicação",
      "Integrações",
      "Atividade",
    ]);
  });

  it("barra rola na horizontal e cada aba tem alvo de toque >= 44px", () => {
    renderEnvironment();
    const nav = screen.getByLabelText("Áreas do bot");
    expect(nav.className).toContain("overflow-x-auto");
    for (const tab of BOT_ENVIRONMENT_TABS) {
      const button = screen.getByRole("button", { name: tab.label });
      expect(button.className).toContain("min-h-[44px]");
    }
  });

  it("aba Computador aponta para a sala real do bot no Escritório", () => {
    renderEnvironment();
    fireEvent.click(screen.getByRole("button", { name: "Computador" }));
    const panel = screen.getByTestId("bot-computer-panel");
    expect(panel.textContent).toContain("Escritório");
    const link = screen.getByRole("link", { name: /sala do Atlas/i });
    expect(link.getAttribute("href")).toBe("/escritorio/bot-9");
  });

  it("aba Cofre é real (F4 fogo): formulário seguro de login, sem termos internos", () => {
    const { container } = renderEnvironment();
    fireEvent.click(screen.getByRole("button", { name: "Cofre" }));
    const panel = screen.getByTestId("bot-vault-panel");
    expect(panel.textContent).toContain("Guardar login de site");
    expect(panel.textContent).toContain("nunca passa pelo chat");
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(panel.textContent).not.toMatch(/gate|payload|provider|F4/i);
  });
});
