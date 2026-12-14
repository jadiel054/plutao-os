// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  ExpandableText,
  HelpTip,
  PULL_REFRESH_THRESHOLD,
  Stepper,
  clampStepperValue,
  helpTipPlacement,
  pullRefreshDistance,
} from "@/components/ui/micro";

(globalThis as unknown as { React: typeof React }).React = React;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("HelpTip (ajuda contextual ?)", () => {
  it("abre a explicação ao toque e fecha com Esc", () => {
    render(
      <HelpTip label="mandato de publicação">
        Autorização prévia e limitada para o bot publicar sozinho.
      </HelpTip>
    );
    const button = screen.getByRole("button", { name: "O que é: mandato de publicação" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("note")).toBeNull();

    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("note").textContent).toContain("Autorização prévia");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("fecha ao tocar fora", () => {
    render(
      <div>
        <HelpTip label="etiqueta">Código que separa as vendas do lote.</HelpTip>
        <p>fora</p>
      </div>
    );
    fireEvent.click(screen.getByRole("button", { name: "O que é: etiqueta" }));
    expect(screen.getByRole("note")).toBeTruthy();
    fireEvent.pointerDown(screen.getByText("fora"));
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("Stepper (teto de mandato)", () => {
  it("clampStepperValue respeita min/max e entrada inválida", () => {
    expect(clampStepperValue(0, 1, 10)).toBe(1);
    expect(clampStepperValue(99, 1, 10)).toBe(10);
    expect(clampStepperValue(3.6, 1, 10)).toBe(4);
    expect(clampStepperValue(Number.NaN, 1, 10)).toBe(1);
  });

  it("botões −/+ chamam onChange dentro do limite e desabilitam nas pontas", () => {
    const onChange = vi.fn();
    render(<Stepper label="teto por dia" value={1} min={1} max={3} onChange={onChange} />);
    const minus = screen.getByRole("button", { name: "Diminuir teto por dia" });
    const plus = screen.getByRole("button", { name: "Aumentar teto por dia" });
    expect((minus as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(plus);
    expect(onChange).toHaveBeenCalledWith(2);
  });
});

describe("ExpandableText (roteiro/legenda)", () => {
  it("texto curto aparece inteiro, sem botão", () => {
    render(<ExpandableText text="Legenda curta #publi" />);
    expect(screen.getByText("Legenda curta #publi")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ver mais/ })).toBeNull();
  });

  it("texto longo recolhe e expande ao toque", () => {
    const long = "linha do roteiro\n".repeat(30);
    render(<ExpandableText text={long} />);
    const toggle = screen.getByRole("button", { name: /Ver mais/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: /Ver menos/ }).getAttribute("aria-expanded")).toBe(
      "true"
    );
  });
});

describe("pullRefreshDistance (pull to refresh)", () => {
  it("amortece o gesto, nunca negativo e com teto", () => {
    expect(pullRefreshDistance(100, 90)).toBe(0);
    expect(pullRefreshDistance(100, 100)).toBe(0);
    expect(pullRefreshDistance(100, 228)).toBe(PULL_REFRESH_THRESHOLD);
    expect(pullRefreshDistance(0, 1000)).toBe(96);
  });
});

describe("helpTipPlacement (tooltip ? sem cortar)", () => {
  const base = {
    anchorTop: 100,
    anchorBottom: 144,
    tipWidth: 240,
    tipHeight: 120,
    viewportWidth: 360,
    viewportHeight: 640,
  };

  it("âncora no meio: abre abaixo, sem deslocar", () => {
    expect(helpTipPlacement({ ...base, anchorLeft: 16 })).toEqual({
      left: 0,
      above: false,
    });
  });

  it("âncora perto da borda direita: clamp para dentro da viewport", () => {
    const placement = helpTipPlacement({ ...base, anchorLeft: 320 });
    // balão de 240px em viewport de 360 com margem 8: começa em 112
    expect(320 + placement.left).toBe(112);
    expect(320 + placement.left + base.tipWidth).toBeLessThanOrEqual(360 - 8);
  });

  it("perto do rodapé: flip para cima", () => {
    const placement = helpTipPlacement({
      ...base,
      anchorLeft: 16,
      anchorTop: 560,
      anchorBottom: 604,
    });
    expect(placement.above).toBe(true);
  });

  it("viewport estreita (320px): nunca passa da margem", () => {
    const placement = helpTipPlacement({
      ...base,
      anchorLeft: 280,
      viewportWidth: 320,
    });
    expect(280 + placement.left).toBeGreaterThanOrEqual(8);
    expect(280 + placement.left + base.tipWidth).toBeLessThanOrEqual(320 - 8);
  });
});
