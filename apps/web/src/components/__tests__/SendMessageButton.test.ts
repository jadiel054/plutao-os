// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getSendMessageButtonMode, SendMessageButton } from "@/components/SendMessageButton";

afterEach(cleanup);

describe("SendMessageButton contract", () => {
  it("uses an upward arrow and submits while idle", () => {
    expect(getSendMessageButtonMode(false)).toEqual({
      type: "submit",
      icon: "arrow-up",
      ariaLabel: "Enviar mensagem",
    });
  });

  it("uses a square and stops instead of submitting while processing", () => {
    expect(getSendMessageButtonMode(true)).toEqual({
      type: "button",
      icon: "square",
      ariaLabel: "Parar execução do agente",
    });
  });

  it("executando com texto digitado: modo Enfileirar (submit)", () => {
    expect(getSendMessageButtonMode(true, true)).toEqual({
      type: "submit",
      icon: "queue",
      ariaLabel: "Enfileirar mensagem",
    });
  });
});

describe("SendMessageButton — fila pelo botão (bateria 2026-12-20)", () => {
  it("executando com rascunho mostra Enfileirar E Parar ao lado", () => {
    const onStop = vi.fn();
    render(
      React.createElement(SendMessageButton, {
        isProcessing: true,
        hasDraft: true,
        onStop,
      })
    );
    const queue = screen.getByRole("button", { name: "Enfileirar mensagem" });
    expect(queue.textContent).toContain("Enfileirar");
    expect((queue as HTMLButtonElement).type).toBe("submit");
    const stop = screen.getByRole("button", { name: "Parar execução do agente" });
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("executando sem rascunho mostra só Parar; parado mostra Enviar", () => {
    const { rerender } = render(
      React.createElement(SendMessageButton, { isProcessing: true, hasDraft: false })
    );
    expect(screen.getByRole("button", { name: "Parar execução do agente" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enfileirar mensagem" })).toBeNull();
    rerender(React.createElement(SendMessageButton, { isProcessing: false, hasDraft: true }));
    expect(screen.getByRole("button", { name: "Enviar mensagem" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Parar execução do agente" })).toBeNull();
  });
});
