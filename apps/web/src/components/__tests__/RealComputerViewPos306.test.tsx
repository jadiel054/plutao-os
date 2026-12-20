// @vitest-environment jsdom
/**
 * Pós-#306 (falha 3): card AO VIVO × interior DESLIGADO com botão Ligar.
 * O interior nascia "offline" e só corrigia quando o próprio poll
 * respondia. Agora: estado vivo conhecido do card manda, e antes da
 * primeira leitura é "verificando…" — nunca desligado, nunca Ligar.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { act, render, screen } from "@testing-library/react";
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
      expect(screen.getByText(/aberta em outra janela/)).toBeTruthy();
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
