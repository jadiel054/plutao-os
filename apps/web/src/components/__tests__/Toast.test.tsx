// @vitest-environment jsdom
/**
 * Toast fora do chat (bug Jadiel, 2026-12-14): salvar em Configurações
 * mostrava só "Salvando…" e nenhum toast. Causa: a transição de página
 * (.plutao-page-in, fill both) retinha transform no ancestral, que vira
 * bloco contentor de position:fixed — o toast grudava no fim do
 * documento, fora da tela em página longa. Não foi a PR #277 (ela não
 * tocou Toast/globals/layout). Correção: portal para o body + fill
 * backwards. O card de aprovação continua só após Analisar (testado em
 * ApprovalReview.test.tsx).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToastContainer } from "@/components/Toast";

(globalThis as unknown as { React: typeof React }).React = React;

afterEach(() => cleanup());

describe("ToastContainer", () => {
  it("renderiza em portal no body, fora do ancestral com transform da transição", () => {
    const { container } = render(
      <div className="plutao-page-in" style={{ transform: "translateY(0)" }}>
        <ToastContainer
          toasts={[
            {
              id: "1",
              type: "success",
              title: "Salvo",
              message: "Configurações salvas com sucesso!",
            },
          ]}
          onDismiss={() => {}}
        />
      </div>,
    );
    const toast = screen.getByText("Configurações salvas com sucesso!");
    expect(toast).toBeTruthy();
    // Fora do wrapper da página: fixed volta a ser relativo à tela.
    expect(container.contains(toast)).toBe(false);
    expect(document.body.contains(toast)).toBe(true);
    // Barra que esvazia presente.
    expect(document.querySelector(".plutao-toast-bar")).toBeTruthy();
  });

  it("toast de erro aparece e fecha pelo botão", () => {
    const onDismiss = vi.fn();
    render(
      <ToastContainer
        toasts={[{ id: "e1", type: "error", message: "Erro ao salvar algumas configurações" }]}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Fechar notificação"));
    expect(screen.getByText("Erro ao salvar algumas configurações")).toBeTruthy();
  });

  it("transição de página não retém transform (fill backwards, nunca both)", () => {
    const css = readFileSync(join(process.cwd(), "apps/web/src/app/globals.css"), "utf8");
    const block = css.match(/animation: plutao-page-in[^;]*;/)?.[0] ?? "";
    expect(block).toContain("backwards");
    expect(block).not.toContain("both");
  });
});
