// @vitest-environment jsdom
/**
 * Cartões de subagentes no chat principal: nome/estado/tarefa/
 * evidência visíveis, vazio não renderiza nada (sem fingir
 * subagente), alvo de toque grande para app/mobile.
 */
import { describe, expect, it } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import { SubagentActivityCards } from "@/components/chat/SubagentActivity";
import type { SubagentActivityView } from "@/lib/chat/subagentActivity";

(globalThis as unknown as { React: typeof React }).React = React;

function view(over: Partial<SubagentActivityView> = {}): SubagentActivityView {
  return {
    id: "mission-1",
    botId: "bot-1",
    botName: "Bot Loja",
    botAvatar: null,
    botAvatarUrl: null,
    state: "executando",
    detail: "executando a parte dele na tarefa",
    task: "pesquisa de preços",
    evidenceSummary: "1 evidência verificada. Última: 12 anúncios coletados",
    resultSummary: null,
    updatedAt: "2026-12-25T12:00:00.000Z",
    ...over,
  };
}

describe("SubagentActivityCards", () => {
  it("sem delegação real, nada aparece", () => {
    const { container } = render(<SubagentActivityCards subagents={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("mostra quem ajuda, estado vivo, tarefa e evidência — sem JSON cru", () => {
    const { container } = render(
      <SubagentActivityCards
        subagents={[
          view(),
          view({
            id: "mission-2",
            botId: "bot-2",
            botName: "Vendas",
            state: "concluído",
            detail: "entregou a parte dele",
            task: "roteiro do vídeo",
            evidenceSummary: "Sem evidência verificada registrada ainda.",
            resultSummary: "Relatório de Vendas: roteiro pronto.",
          }),
          view({
            id: "mission-3",
            botId: "bot-3",
            botName: "Pesquisa",
            state: "falhou",
            detail: "não conseguiu concluir a parte dele",
            task: "comparar fornecedores",
            evidenceSummary: "Sem evidência verificada registrada ainda.",
            resultSummary: "Motivo registrado: esperando seu login para continuar",
          }),
        ]}
      />
    );
    expect(screen.getByText("Ajudando nesta tarefa")).toBeTruthy();
    expect(screen.getByText(/1 subagente trabalhando agora/)).toBeTruthy();
    expect(screen.getByText("Bot Loja")).toBeTruthy();
    expect(screen.getByText("executando")).toBeTruthy();
    expect(screen.getByText("concluído")).toBeTruthy();
    expect(screen.getByText("falhou")).toBeTruthy();
    expect(screen.getByText(/12 anúncios coletados/)).toBeTruthy();
    expect(screen.getByText(/Relatório de Vendas/)).toBeTruthy();
    expect(container.innerHTML).not.toContain("{");
    expect(container.querySelectorAll("[data-subagent-state]")).toHaveLength(3);
  });

  it("link do espaço do bot tem alvo de toque ≥44px (app/mobile, sem hover)", () => {
    render(<SubagentActivityCards subagents={[view()]} />);
    const link = screen.getByRole("link", { name: /Abrir o espaço de Bot Loja/ });
    expect(link.getAttribute("href")).toBe("/bots/bot-1");
    expect(link.className).toContain("min-h-11");
  });
});
