// @vitest-environment jsdom
/**
 * Pós-#306 (falha 3): card AO VIVO × interior DESLIGADO com botão Ligar.
 * O interior nascia "offline" e só corrigia quando o próprio poll
 * respondia. Agora: estado vivo conhecido do card manda, e antes da
 * primeira leitura é "verificando…" — nunca desligado, nunca Ligar.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RealComputerView } from "@/components/RealComputerView";

(globalThis as unknown as { React: typeof React }).React = React;

beforeEach(() => {
  // Poll nunca responde durante o teste: o estado inicial é o que vale.
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener() {}
      close() {}
    }
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("RealComputerView — estado consistente com o card (pós-#306)", () => {
  it("sessão viva conhecida: interior diz conectado, sem botão Ligar", () => {
    render(<RealComputerView conversationId="conv-1" controller="agent" knownStatus="ready" />);
    expect(screen.getByText(/Tela do computador · conectado/)).toBeTruthy();
    expect(screen.queryByText("Ligar computador")).toBeNull();
    expect(screen.queryByText(/desligado/)).toBeNull();
  });

  it("stream cai (canal em outra instância): tenta de novo sozinho sem clique", async () => {
    vi.useFakeTimers();
    try {
      const sources: Array<{ listeners: Record<string, () => void>; close: () => void }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          json: async () => ({
            controller: "agent",
            session: { status: "ready", controller: "agent", channelOwner: "elsewhere" },
          }),
        }))
      );
      vi.stubGlobal(
        "EventSource",
        class {
          listeners: Record<string, () => void> = {};
          constructor() {
            sources.push(this as never);
          }
          addEventListener(name: string, fn: () => void) {
            this.listeners[name] = fn;
          }
          close() {}
        }
      );
      render(<RealComputerView conversationId="conv-1" controller="agent" knownStatus="ready" />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(sources.length).toBe(1);
      // 409 CHANNEL_BUSY: EventSource dispara error.
      act(() => sources[0]!.listeners["error"]?.());
      expect(screen.getByText(/se reconectando aqui/)).toBeTruthy();
      await act(async () => {
        vi.advanceTimersByTime(3_000);
      });
      expect(sources.length).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("antes da primeira leitura: verificando…, sem Ligar nem desligado", () => {
    render(<RealComputerView conversationId="conv-1" controller="agent" />);
    expect(screen.getByText(/verificando…/)).toBeTruthy();
    expect(screen.queryByText("Ligar computador")).toBeNull();
    expect(screen.queryByText(/desligado/)).toBeNull();
  });
});

describe("RealComputerView — um controle por superfície (bateria D)", () => {
  it("gate pendente + desligado: cabeçalho nomeia a espera, nunca desligado", () => {
    render(
      <RealComputerView conversationId="conv-1" controller="agent" knownStatus="offline"
        gatePending gateKind="login_password" gatePlatform="kiwify" runStatus="waiting_user" />
    );
    expect(screen.getByText(/esperando seu login na Kiwify/)).toBeTruthy();
    expect(screen.queryByText(/desligado/)).toBeNull();
  });

  it("devolver direto com gate pendente diz 'sem concluir' e manda keep", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      return {
        ok: true,
        json: async () => ({
          controller: "human",
          session: { status: "ready", controller: "human" },
        }),
      };
    }));
    render(
      <RealComputerView conversationId="conv-1" controller="human" knownStatus="ready"
        gatePending gateKind="manual_login" gatePlatform="kiwify" runStatus="waiting_user" botId="bot1" />
    );
    const release = await screen.findByTestId("computer-release");
    expect(release.textContent).toContain("Devolver sem concluir");
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByTestId("computer-release"));
    await waitFor(() =>
      expect(calls.some((c) => (c.body as { gateOutcome?: string } | null)?.gateOutcome === "keep")).toBe(true)
    );
  });

  it("hideTakeover/hideClose escondem duplicados do pai", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ controller: "agent", session: { status: "ready", controller: "agent" } }),
    })));
    render(
      <RealComputerView conversationId="conv-1" controller="agent" knownStatus="ready"
        hideTakeoverControl hideCloseControl hideReleaseControl />
    );
    await waitFor(() => expect(screen.getByText(/conectado/)).toBeTruthy());
    expect(screen.queryByTestId("computer-takeover")).toBeNull();
    expect(screen.queryByText("Encerrar sessão")).toBeNull();
  });
});

describe("RealComputerView — computador em outra conversa (fluxo completo 2026-12-28)", () => {
  it("nomeia outra conversa e oferece encerrar anterior e ligar aqui com confirmação", async () => {
    const calls: Array<{ method?: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        calls.push({
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        if (init?.method === "POST") {
          return {
            ok: true,
            json: async () => ({
              controller: "agent",
              session: { status: "creating", controller: "agent", elsewhere: null },
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            controller: "agent",
            session: {
              status: "offline",
              controller: "agent",
              activeElsewhere: true,
              elsewhere: { conversationId: "conv-velha", blockedBy: "active", canTransfer: false },
            },
          }),
        };
      })
    );
    const { container } = render(
      <RealComputerView conversationId="conv-nova" controller="agent" knownStatus="offline" />
    );
    const view = within(container);
    expect((await view.findAllByText(/aberto em outra conversa/)).length).toBeGreaterThan(0);
    expect(view.queryByText("Ligar computador")).toBeNull();
    expect(view.queryByText(/desligado/)).toBeNull();
    fireEvent.click(view.getByText("Encerrar anterior e ligar aqui"));
    fireEvent.click(await view.findByText(/Confirmar: encerrar anterior e ligar aqui/));
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "POST" &&
            (c.body as { action?: string } | null)?.action === "close_previous_and_start"
        )
      ).toBe(true)
    );
  });

  it("controle humano em outra conversa: sem botão de encerrar, instrução nomeada", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          controller: "agent",
          session: {
            status: "offline",
            controller: "agent",
            activeElsewhere: true,
            elsewhere: { conversationId: "conv-velha", blockedBy: "human", canTransfer: false },
          },
        }),
      }))
    );
    const { container } = render(
      <RealComputerView conversationId="conv-nova" controller="agent" knownStatus="offline" />
    );
    const view = within(container);
    expect(await view.findByText(/sob o seu controle/)).toBeTruthy();
    expect(view.queryByText("Encerrar anterior e ligar aqui")).toBeNull();
    expect(view.queryByText("Ligar computador")).toBeNull();
  });
});
