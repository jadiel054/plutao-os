// @vitest-environment jsdom
/**
 * Regressão do crash da sala do bot (teste profundo 2026-12-15):
 * GET /api/bots/[id] responde `{ bot: {...} }`, mas a sala tratava a
 * resposta como se fosse o bot direto — `bot.name` vinha undefined e o
 * BotAvatar quebrava no `.trim()`, derrubando a página inteira com
 * "Application error". A sala tem de desembrulhar `{ bot }`, validar o
 * formato e isolar erro de seção sem derrubar o resto.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import BotRoomPage from "../page";

(globalThis as unknown as { React: typeof React }).React = React;

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "bot-1" }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/components/Header", () => ({ Header: () => null }));
vi.mock("@/components/office/BotMonitor", () => ({
  BotMonitor: ({ bot }: { bot: { name: string } }) => <div>monitor:{bot.name}</div>,
}));
vi.mock("@/components/chat/BotConversation", () => ({
  BotConversation: ({ botName }: { botName?: string }) => <div>chat:{botName}</div>,
}));
vi.mock("@/components/bots/BotEnvironment", () => ({
  BotEnvironment: ({ bot }: { bot: { name: string } }) => {
    if (bot.name === "Bot Quebra") throw new Error("falha simulada da seção");
    return <div>ambiente:{bot.name}</div>;
  },
}));

const BOT = {
  id: "bot-1",
  name: "Bot Loja",
  description: "Loja de afiliados",
  avatar: null,
  avatarUrl: null,
  handle: "@loja",
  autonomyLevel: "standard",
  tools: [],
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

function mockFetch(body: unknown, ok = true, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok,
      status,
      json: async () => body,
    }))
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sala do bot (/escritorio/[id])", () => {
  it("desembrulha { bot } da API e abre a sala sem crash", async () => {
    mockFetch({ bot: BOT });
    render(<BotRoomPage />);
    expect(await screen.findByRole("heading", { name: "Bot Loja" })).toBeTruthy();
    expect(screen.getByText("monitor:Bot Loja")).toBeTruthy();
    expect(screen.getByText("ambiente:Bot Loja")).toBeTruthy();
    // Sala do Bot PR2: chat próprio + abas Chat|Computador|Execução.
    expect(screen.getByText("chat:Bot Loja")).toBeTruthy();
    expect(screen.getByTestId("room-tab-chat")).toBeTruthy();
    expect(screen.getByTestId("room-tab-computador")).toBeTruthy();
    expect(screen.getByTestId("room-tab-execucao")).toBeTruthy();
  });

  it("resposta fora do formato vira erro honesto com retry, não crash", async () => {
    mockFetch({ inesperado: true });
    render(<BotRoomPage />);
    expect(await screen.findByTestId("room-error")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tentar novamente" })).toBeTruthy();
  });

  it("erro numa seção não derruba a sala inteira", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetch({ bot: { ...BOT, name: "Bot Quebra" } });
    render(<BotRoomPage />);
    expect(await screen.findByRole("heading", { name: "Bot Quebra" })).toBeTruthy();
    expect(screen.getByText("monitor:Bot Quebra")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("room-section-error")).toBeTruthy());
  });
});
