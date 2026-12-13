// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  RollingNumber,
  StoreSwipeArea,
  StoreTabBar,
  nextStoreTab,
  rollingValueAt,
} from "@/components/bots/store/StoreSpaceUi";

(globalThis as unknown as { React: typeof React }).React = React;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("nextStoreTab (deslizar entre abas)", () => {
  it("avança e volta na ordem das 5 abas, sem passar das pontas", () => {
    expect(nextStoreTab("fila", 1)).toBe("computador");
    expect(nextStoreTab("computador", 1)).toBe("chat");
    expect(nextStoreTab("chat", -1)).toBe("computador");
    expect(nextStoreTab("conversao", 1)).toBe("conversao");
    expect(nextStoreTab("fila", -1)).toBe("fila");
  });
});

describe("rollingValueAt (números rolando)", () => {
  it("começa na origem, termina no destino e nunca passa dele", () => {
    expect(rollingValueAt(0, 80, 0)).toBe(0);
    expect(rollingValueAt(0, 80, 1)).toBe(80);
    expect(rollingValueAt(0, 80, 2)).toBe(80);
    expect(rollingValueAt(80, 0, 1)).toBe(0);
    const meio = rollingValueAt(0, 80, 0.5);
    expect(meio).toBeGreaterThan(40);
    expect(meio).toBeLessThan(80);
  });
});

describe("StoreTabBar", () => {
  it("mostra as 5 abas com a ativa selecionada e troca ao tocar", () => {
    const onChange = vi.fn();
    render(<StoreTabBar activeTab="cofre" onChange={onChange} />);
    for (const label of ["Fila", "Computador", "Chat", "Cofre", "Conversão"]) {
      expect(screen.getByRole("tab", { name: new RegExp(label) })).toBeDefined();
    }
    expect(
      screen.getByRole("tab", { name: /Cofre/ }).getAttribute("aria-selected")
    ).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: /Conversão/ }));
    expect(onChange).toHaveBeenCalledWith("conversao");
  });
});

describe("StoreSwipeArea", () => {
  it("swipe horizontal troca de aba; vertical não", () => {
    const onChange = vi.fn();
    const { container } = render(
      <StoreSwipeArea activeTab="fila" onChange={onChange}>
        <p>conteúdo da fila</p>
      </StoreSwipeArea>
    );
    const area = container.firstElementChild as HTMLElement;
    fireEvent.touchStart(area, { touches: [{ clientX: 300, clientY: 200 }] });
    fireEvent.touchEnd(area, { changedTouches: [{ clientX: 180, clientY: 210 }] });
    expect(onChange).toHaveBeenCalledWith("computador");

    onChange.mockClear();
    fireEvent.touchStart(area, { touches: [{ clientX: 200, clientY: 100 }] });
    fireEvent.touchEnd(area, { changedTouches: [{ clientX: 210, clientY: 320 }] });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("RollingNumber", () => {
  it("respeita reduced-motion e mostra o valor final", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    );
    render(<RollingNumber value={1234} />);
    expect(screen.getByLabelText("1234").textContent).toBe("1.234");
  });
});
