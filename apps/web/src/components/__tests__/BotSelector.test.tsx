// @vitest-environment jsdom
/**
 * Prova no aparelho pós-#329 (2026-12-18): a presença central já mostra
 * avatar e nome; o seletor no canto duplicava os dois. Agora é só um
 * botão discreto com ícone que abre o menu de bots — avatar e nome só
 * dentro do menu, para escolher.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { BotSelector } from "@/components/chat/BotSelector";

(globalThis as unknown as { React: typeof React }).React = React;

const bots = [
  { id: "loja", name: "Bot Loja", avatar: null, description: "Afiliados" },
];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("sem rede no teste"))));
});

describe("BotSelector", () => {
  it("fechado: botão discreto sem avatar nem nome visíveis", () => {
    const { container } = render(
      <BotSelector bots={bots} selectedBotId={null} onSelect={() => {}} />
    );
    const button = screen.getByRole("button", { name: /Bot da conversa:/ });
    expect(button.textContent).not.toContain("Nix");
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText("Bot Loja")).toBeNull();
  });

  it("clicar abre o menu com os bots e escolher chama onSelect", () => {
    const onSelect = vi.fn();
    render(<BotSelector bots={bots} selectedBotId={null} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: /Bot da conversa:/ }));
    expect(screen.getByRole("listbox", { name: "Escolher bot" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /Bot Loja/ }));
    expect(onSelect).toHaveBeenCalledWith("loja");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("bot selecionado também não duplica nome fora do menu", () => {
    render(<BotSelector bots={bots} selectedBotId="loja" onSelect={() => {}} />);
    const button = screen.getByRole("button", { name: /Bot Loja/ });
    expect(button.textContent).not.toContain("Bot Loja");
  });
});
