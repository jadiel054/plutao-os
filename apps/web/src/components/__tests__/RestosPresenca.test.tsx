// @vitest-environment jsdom
/**
 * Restos da bateria E (componentes): identidade do cabeçalho não
 * alterna com poll que perde o bot, um único controle Devolver por
 * vez no card de intervenção e card de login nomeando a plataforma
 * sem termo interno nem dump monoespaçado.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FloatingAgentPresence } from "@/components/chat/FloatingAgentPresence";
import { ComputerInterventionCard } from "@/components/ComputerInterventionCard";
import { SecureCredentialCard } from "@/components/SecureCredentialCard";
import { deriveFloatingPresence } from "@/lib/chat/floatingPresence";

vi.mock("@/components/RealComputerView", () => ({
  RealComputerView: () => <div data-testid="real-view-stub" />,
}));

const idle = deriveFloatingPresence({
  sending: false,
  toolCalls: [],
  hasContent: true,
  pendingApprovals: 0,
  live: { status: "idle", phase: null, muted: false },
  browser: null,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("FloatingAgentPresence — identidade estável", () => {
  it("bot some por um poll: nome não alterna para o fallback genérico", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <FloatingAgentPresence
        agentName="Pluto"
        agentAvatar="nix"
        bot={{ name: "Bot Loja", avatar: null }}
        presence={idle}
      />
    );
    expect(screen.getByText("Bot Loja")).toBeTruthy();
    rerender(
      <FloatingAgentPresence agentName="Pluto" agentAvatar="nix" bot={null} presence={idle} />
    );
    expect(screen.getByText("Bot Loja")).toBeTruthy();
    expect(screen.queryByText("Pluto")).toBeNull();
    // Troca sustentada além da graça: aí sim o agente principal assume.
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText("Pluto")).toBeTruthy();
  });

  it("nome específico novo troca na hora", () => {
    const { rerender } = render(
      <FloatingAgentPresence
        agentName="Nix"
        agentAvatar="nix"
        bot={{ name: "Bot Loja", avatar: null }}
        presence={idle}
      />
    );
    rerender(
      <FloatingAgentPresence agentName="Nix" agentAvatar="nix" bot={null} presence={idle} />
    );
    expect(screen.getByText("Nix")).toBeTruthy();
  });
});

describe("ComputerInterventionCard — um Devolver por vez, plataforma nomeada", () => {
  beforeEach(() => {
    let controller = "agent";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const reply = (b: unknown) => ({ ok: true, json: async () => b });
        if (method === "GET" && url.includes("/gate")) {
          return reply({
            gate: {
              id: "gate-1",
              kind: "login_password",
              platform: "dashboard.kiwify.com.br",
              origin: "https://dashboard.kiwify.com.br",
              accountLabel: null,
              expiresAt: null,
              createdAt: null,
              reason: "checkpoint: login no cofre",
            },
            run: {
              id: "run-1",
              status: "waiting_user",
              objective: "entrar na Kiwify e ver produtos",
              botId: "bot-1",
              conversationId: "conv-1",
            },
            lastGateClosed: null,
          });
        }
        if (method === "POST" && body.action === "takeover") {
          controller = "human";
          return reply({ controller });
        }
        return reply({ controller });
      })
    );
  });

  it("título nomeia Kiwify (não Dashboard) e diálogo esconde o botão de abrir", async () => {
    const { container } = render(<ComputerInterventionCard conversationId="conv-1" />);
    expect(await screen.findByText(/Login na Kiwify/)).toBeTruthy();
    expect(container.textContent).not.toContain("Dashboard");
    expect(container.textContent).not.toMatch(/checkpoint|cofre/i);
    expect(container.innerHTML).not.toContain("font-mono");

    fireEvent.click(await screen.findByTestId("intervention-takeover"));
    fireEvent.click(await screen.findByTestId("intervention-release-open"));
    await waitFor(() => expect(screen.getByTestId("intervention-dialog")).toBeTruthy());
    // Com o diálogo aberto restam só as duas saídas nomeadas.
    expect(screen.queryByTestId("intervention-release-open")).toBeNull();
    expect(screen.getByTestId("intervention-release-confirm")).toBeTruthy();
    expect(screen.getByTestId("intervention-release-keep")).toBeTruthy();
    const devolver = [...container.querySelectorAll("button")].filter((b) =>
      /devolver/i.test(b.textContent ?? "")
    );
    expect(devolver).toHaveLength(2);
  });
});

describe("SecureCredentialCard — plataforma nomeada, sem cofre/mono", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const reply = (b: unknown) => ({ ok: true, json: async () => b });
        if (url.includes("/gate")) {
          return reply({
            gate: {
              id: "gate-1",
              kind: "login_password",
              platform: "dashboard.kiwify.com.br",
              origin: "https://dashboard.kiwify.com.br",
              accountLabel: null,
              expiresAt: null,
              createdAt: null,
              reason: "checkpoint do cofre",
            },
            run: {
              id: "run-1",
              status: "waiting_user",
              objective: "entrar na Kiwify (checkpoint)",
              botId: "bot-1",
              conversationId: "conv-1",
            },
            lastGateClosed: null,
          });
        }
        if (url.includes("/api/bots?")) return reply({ bots: [{ id: "bot-1", name: "Bot Loja" }] });
        return reply({});
      })
    );
  });

  it("nomeia Kiwify, humaniza objetivo/motivo e não usa fonte monoespaçada", async () => {
    const { container } = render(
      <SecureCredentialCard conversationId="conv-1" preferredBotId="bot-1" />
    );
    expect(await screen.findByTestId("secure-credential-card")).toBeTruthy();
    expect(screen.getAllByText(/Kiwify/).length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain("Dashboard");
    expect(container.textContent).not.toMatch(/cofre|checkpoint/i);
    expect(container.innerHTML).not.toContain("font-mono");
  });
});
