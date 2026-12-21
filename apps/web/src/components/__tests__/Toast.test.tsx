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
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToastContainer, coalesceToasts } from "@/components/Toast";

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

describe("ToastContainer — dedupe de mensagem+tipo idênticos", () => {
  it("coalesce duplicados visíveis num toast só; tipo/mensagem diferentes ficam", () => {
    render(
      <ToastContainer
        toasts={[
          { id: "1", type: "warning", message: "Provedor principal indisponível" },
          { id: "2", type: "warning", message: "Provedor principal indisponível" },
          { id: "3", type: "warning", message: "Provedor principal indisponível", title: "Aviso" },
          { id: "4", type: "error", message: "Provedor principal indisponível" },
          { id: "5", type: "warning", message: "Outra mensagem" },
        ]}
        onDismiss={() => {}}
      />,
    );
    // 3 warnings idênticos -> 1; error de mesma mensagem e warning
    // de outra mensagem continuam visíveis.
    expect(screen.getAllByText("Provedor principal indisponível")).toHaveLength(2);
    expect(screen.getByText("Outra mensagem")).toBeTruthy();
    expect(screen.getAllByLabelText("Fechar notificação")).toHaveLength(3);
  });

  it("fechar o coalescido dispensa o grupo inteiro (duplicado não ressuscita)", () => {
    vi.useFakeTimers();
    try {
      const onDismiss = vi.fn();
      render(
        <ToastContainer
          toasts={[
            { id: "1", type: "error", message: "Erro no streaming de resposta" },
            { id: "2", type: "error", message: "Erro no streaming de resposta" },
          ]}
          onDismiss={onDismiss}
        />,
      );
      expect(screen.getAllByText("Erro no streaming de resposta")).toHaveLength(1);
      fireEvent.click(screen.getByLabelText("Fechar notificação"));
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(onDismiss.mock.calls.map((c) => c[0]).sort()).toEqual(["1", "2"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesceToasts mantém posição da 1ª ocorrência e dados da mais recente", () => {
    const groups = coalesceToasts([
      { id: "1", type: "info", message: "a" },
      { id: "2", type: "info", message: "b" },
      { id: "3", type: "info", message: "a", title: "novo" },
    ]);
    expect(groups.map((g) => g.toast.id)).toEqual(["3", "2"]);
    expect(groups[0].ids).toEqual(["1", "3"]);
    expect(groups[0].toast.title).toBe("novo");
  });
});

describe("ToastContainer — confirmação pendente", () => {
  it("persistente não expira, Analisar abre e Depois adia", () => {
    vi.useFakeTimers();
    try {
      const onAnalyze = vi.fn();
      const onDismiss = vi.fn();
      render(
        <ToastContainer
          toasts={[
            {
              id: "confirm-1",
              type: "warning",
              title: "Confirmação pendente",
              message: "Uma tarefa precisa da sua confirmação.",
              persistent: true,
              action: { label: "Analisar", onClick: onAnalyze },
            },
          ]}
          onDismiss={onDismiss}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(30000);
      });
      expect(screen.getByText("Confirmação pendente")).toBeTruthy();
      expect(document.querySelector(".plutao-toast-bar")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /Analisar/ }));
      expect(onAnalyze).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Depois" }));
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(onDismiss).toHaveBeenCalledWith("confirm-1");
    } finally {
      vi.useRealTimers();
    }
  });
});
