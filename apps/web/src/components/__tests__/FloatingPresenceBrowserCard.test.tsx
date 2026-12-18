// @vitest-environment jsdom
/**
 * Frente B (2026-12-15): avatar flutuante com pílula de atividade real
 * e card do navegador no chat — minimiza no ocioso, nomeia a atividade,
 * prévia só com quadro real e botão grande para a tela cheia.
 */
import { describe, expect, it, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { FloatingAgentPresence } from "@/components/chat/FloatingAgentPresence";
import { BrowserSessionCard } from "@/components/chat/BrowserSessionCard";
import { deriveFloatingPresence } from "@/lib/chat/floatingPresence";

(globalThis as unknown as { React: typeof React }).React = React;

const idle = deriveFloatingPresence({
  sending: false,
  toolCalls: [],
  hasContent: true,
  pendingApprovals: 0,
  live: { status: "idle", phase: null, muted: false },
  browser: null,
});

describe("FloatingAgentPresence", () => {
  it("ocioso: minimizado, só o nome que o usuário deu ao agente", () => {
    const { container } = render(
      <FloatingAgentPresence agentName="Nix" agentAvatar="nix" presence={idle} />
    );
    expect(screen.getByText("Nix")).toBeTruthy();
    expect(container.querySelector("[data-minimized='true']")).toBeTruthy();
    expect(container.querySelector("[data-kind='idle']")).toBeTruthy();
  });

  it("ativo: tamanho cheio com atividade real nomeada na pílula", () => {
    const presence = deriveFloatingPresence({
      sending: true,
      toolCalls: [{ provider: "github", status: "executing", capability: "prs_get" }],
      hasContent: false,
      pendingApprovals: 0,
      live: { status: "idle", phase: null, muted: false },
      browser: null,
    });
    const { container } = render(
      <FloatingAgentPresence agentName="Nix" agentAvatar="nix" presence={presence} />
    );
    expect(container.querySelector("[data-minimized='false']")).toBeTruthy();
    expect(screen.getByText(/GitHub/)).toBeTruthy();
  });

  it("compacto ao rolar/digitar minimiza mesmo ativo, mantendo o rótulo", () => {
    const presence = deriveFloatingPresence({
      sending: true,
      toolCalls: [],
      hasContent: false,
      pendingApprovals: 0,
      live: { status: "idle", phase: null, muted: false },
      browser: null,
    });
    const { container } = render(
      <FloatingAgentPresence agentName="Nix" agentAvatar="nix" presence={presence} compact />
    );
    expect(container.querySelector("[data-minimized='true']")).toBeTruthy();
    expect(screen.getByText("Trabalhando…")).toBeTruthy();
  });

  it("sem balão externo: nome e estado abaixo, computador orbital ao trabalhar", () => {
    const presence = deriveFloatingPresence({sending:true,toolCalls:[{provider:"github",status:"executing",capability:"prs_get"}],hasContent:false,pendingApprovals:0,live:{status:"idle",phase:null,muted:false},browser:null});
    const { container } = render(<FloatingAgentPresence agentName="Nix" agentAvatar="nix" presence={presence} />);
    expect(container.querySelector("[data-testid='orbital-computer']")).toBeTruthy();
    expect(container.innerHTML).not.toContain("backdrop-blur-md");
  });

  it("conversa de bot mostra o nome do bot", () => {
    render(
      <FloatingAgentPresence
        agentName="Nix"
        agentAvatar="nix"
        bot={{ name: "Bot Loja", avatar: null }}
        presence={idle}
      />
    );
    expect(screen.getByText("Bot Loja")).toBeTruthy();
  });
});

describe("BrowserSessionCard", () => {
  it("sem sessão viva nem ação: não renderiza", () => {
    const { container } = render(
      <BrowserSessionCard
        session={{ loaded: true, status: null, controller: null, frameSrc: "" }}
        browserToolExecuting={false}
        onOpen={() => {}}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it("sessão pronta sem quadro: aguardando tela, sem prévia falsa", () => {
    render(
      <BrowserSessionCard
        session={{ loaded: true, status: "ready", controller: "agent", frameSrc: "" }}
        browserToolExecuting={false}
        onOpen={() => {}}
      />
    );
    expect(screen.getByText("Navegador")).toBeTruthy();
    expect(screen.getByText("Sessão pronta · agente no controle")).toBeTruthy();
    expect(screen.getByText("Aguardando tela do navegador…")).toBeTruthy();
    expect(screen.queryByAltText("Tela real do navegador")).toBeNull();
  });

  it("com quadro real mostra a prévia e o botão abre a tela cheia", () => {
    const onOpen = vi.fn();
    render(
      <BrowserSessionCard
        session={{
          loaded: true,
          status: "ready",
          controller: "human",
          frameSrc: "data:image/jpeg;base64,AAAA",
        }}
        browserToolExecuting={false}
        onOpen={onOpen}
      />
    );
    expect(screen.getByAltText("Tela real do navegador")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Abrir navegador" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
