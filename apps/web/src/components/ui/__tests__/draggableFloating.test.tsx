// @vitest-environment jsdom
/**
 * Flutuantes arrastáveis/recolhíveis (fatia B): limiar arrastar×tocar,
 * clamp acima da barra inferior, posição salva por aparelho, recolher
 * (empurrar/segurar/End/botão do painel) e reabrir no toque sem disparar
 * a ação — no hook e nos dois componentes reais (orbe e Buscar).
 * Não regredir: orbe oculta no /chat, painel de voz, Ctrl/Cmd+K.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useDraggableFloating } from "@/components/ui/useDraggableFloating";
import { GlobalSearch } from "@/components/GlobalSearch";
import { NixVoiceOrb } from "@/components/chat/NixVoiceOrb";

(globalThis as unknown as { React: typeof React }).React = React;

const pathnameRef = vi.hoisted(() => ({ current: "/cockpit" }));
vi.mock("next/navigation", () => ({
  usePathname: () => pathnameRef.current,
}));
vi.mock("@/lib/voice/voicePermissions", () => ({
  readVoicePermissionState: vi.fn(async () => ({
    microphone: "prompt",
    notifications: "prompt",
  })),
  requestMicrophoneAccess: vi.fn(async () => "prompt"),
  requestNotificationAccess: vi.fn(async () => "prompt"),
  runFirstAccessOnboarding: vi.fn(async () => ({
    report: { microphone: "prompt", notifications: "prompt" },
  })),
}));
vi.mock("@/lib/voice/batteryAdvisory", () => ({
  getBatteryAdvisory: vi.fn(async () => ({ message: null })),
}));

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", {
    value: width,
    configurable: true,
  });
  Object.defineProperty(window, "innerHeight", {
    value: height,
    configurable: true,
  });
}

function pointer(
  element: HTMLElement,
  type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel",
  x: number,
  y: number,
  pointerType = "touch"
) {
  fireEvent[type](element, {
    pointerId: 1,
    pointerType,
    button: 0,
    clientX: x,
    clientY: y,
  });
}

function tap(element: HTMLElement, x: number, y: number) {
  pointer(element, "pointerDown", x, y);
  pointer(element, "pointerUp", x, y);
  fireEvent.click(element, { detail: 1 });
}

function drag(
  element: HTMLElement,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  pointerType = "touch"
) {
  pointer(element, "pointerDown", fromX, fromY, pointerType);
  pointer(element, "pointerMove", toX, toY, pointerType);
  pointer(element, "pointerUp", toX, toY, pointerType);
  fireEvent.click(element, { detail: 1 });
}

const STORAGE_KEY = "plutao:floating:test:v1";

function Harness({ onPrimary }: { onPrimary: () => void }) {
  const dragState = useDraggableFloating({
    storageKey: STORAGE_KEY,
    expandedSize: { width: 56, height: 56 },
    collapsedSize: { width: 44, height: 56 },
    label: "Flutuante de teste",
    defaultPosition: (viewport, insets, size) => ({
      x: viewport.width - size.width - (insets.right + 8),
      y: viewport.height - size.height - (insets.bottom + 24),
    }),
  });
  return (
    <>
      <span data-testid="announcement">{dragState.announcement}</span>
      <button
        type="button"
        data-testid="float"
        data-collapsed={dragState.collapsed || undefined}
        ref={(element) => {
          dragState.elementRef.current = element;
        }}
        style={dragState.style}
        {...dragState.handlers}
        onClick={(event) => dragState.handleClick(event, onPrimary)}
      >
        Flutuante
      </button>
    </>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  pathnameRef.current = "/cockpit";
  setViewport(360, 640); // celular: reserva inferior da barra ativa
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ missions: [], bots: [], conversations: [] }),
    }))
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useDraggableFloating", () => {
  it("nasce na posição padrão e toque dispara a ação", () => {
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const float = screen.getByTestId("float");
    // 360-56-16=288; 640-56-(68+24)=492 (acima da barra inferior)
    expect(float.style.left).toBe("288px");
    expect(float.style.top).toBe("492px");
    tap(float, 316, 520);
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it("movimento abaixo do limiar do toque ainda é toque", () => {
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const float = screen.getByTestId("float");
    drag(float, 316, 520, 322, 520); // 6px < 10px (toque)
    expect(onPrimary).toHaveBeenCalledTimes(1);
    expect(float.style.left).toBe("288px");
  });

  it("mouse: 6px já é arrastar e o clique é suprimido", () => {
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const float = screen.getByTestId("float");
    drag(float, 316, 520, 310, 520, "mouse");
    expect(onPrimary).not.toHaveBeenCalled();
    expect(float.style.left).toBe("282px");
  });

  it("arrastar move, salva neste aparelho e não dispara a ação", () => {
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const float = screen.getByTestId("float");
    drag(float, 316, 520, 216, 420);
    expect(onPrimary).not.toHaveBeenCalled();
    expect(float.style.left).toBe("188px");
    expect(float.style.top).toBe("392px");
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")
    ).toMatchObject({ x: 188, y: 392, collapsed: false });
  });

  it("clamp: não cobre a barra inferior nem sai da tela", () => {
    render(<Harness onPrimary={vi.fn()} />);
    const float = screen.getByTestId("float");
    drag(float, 316, 520, 316, 5000);
    expect(float.style.top).toBe("516px"); // 640-68-56
    // Até o canto sem empurrar além do limite: clamp na margem.
    drag(float, 316, 544, 36, 36);
    expect(float.style.left).toBe("8px");
    expect(float.style.top).toBe("8px");
    expect(float.dataset.collapsed).toBeUndefined();
  });

  it("empurrar contra a borda recolhe; toque reabre sem ação", () => {
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const float = screen.getByTestId("float");
    drag(float, 316, 520, 700, 520); // empurra além do limite
    expect(float.dataset.collapsed).toBe("true");
    expect(float.style.left).toBe("316px"); // 360-44 flush na direita
    expect(onPrimary).not.toHaveBeenCalled();
    expect(screen.getByTestId("announcement").textContent).toContain(
      "recolhido"
    );
    tap(float, 338, 520);
    expect(float.dataset.collapsed).toBeUndefined();
    expect(float.style.left).toBe("296px"); // volta à margem direita
    expect(onPrimary).not.toHaveBeenCalled();
    tap(float, 324, 520);
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it("arrastar na vertical ao longo da borda NÃO recolhe", () => {
    render(<Harness onPrimary={vi.fn()} />);
    const float = screen.getByTestId("float");
    drag(float, 316, 520, 316, 320);
    expect(float.dataset.collapsed).toBeUndefined();
    expect(float.style.top).toBe("292px");
  });

  it("segurar recolhe (long-press) sem disparar a ação", () => {
    vi.useFakeTimers();
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const float = screen.getByTestId("float");
    pointer(float, "pointerDown", 316, 520);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    pointer(float, "pointerUp", 316, 520);
    fireEvent.click(float, { detail: 1 });
    expect(float.dataset.collapsed).toBe("true");
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it("restaura posição e estado recolhido salvos, clampados", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ x: 40, y: 120, collapsed: true, edge: "left" })
    );
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const float = screen.getByTestId("float");
    expect(float.dataset.collapsed).toBe("true");
    expect(float.style.left).toBe("0px"); // flush na esquerda
    expect(float.style.top).toBe("120px");
    tap(float, 22, 148);
    expect(float.style.left).toBe("40px");
    expect(float.style.top).toBe("120px");
    expect(onPrimary).not.toHaveBeenCalled();
  });

  it("teclado: setas movem e salvam, End recolhe, Home volta ao padrão", () => {
    const onPrimary = vi.fn();
    render(<Harness onPrimary={onPrimary} />);
    const float = screen.getByTestId("float");
    float.focus();
    fireEvent.keyDown(float, { key: "ArrowLeft" });
    expect(float.style.left).toBe("272px");
    fireEvent.keyDown(float, { key: "ArrowUp", shiftKey: true });
    expect(float.style.top).toBe("444px");
    expect(
      JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}")
    ).toMatchObject({ x: 272, y: 444 });
    fireEvent.keyDown(float, { key: "End" });
    expect(float.dataset.collapsed).toBe("true");
    // Enter no recolhido reabre, não dispara a ação.
    fireEvent.click(float, { detail: 0 });
    expect(float.dataset.collapsed).toBeUndefined();
    expect(onPrimary).not.toHaveBeenCalled();
    fireEvent.keyDown(float, { key: "Home" });
    expect(float.style.left).toBe("288px");
    expect(float.style.top).toBe("492px");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    // Enter expandido = ação principal (botão continua botão).
    fireEvent.click(float, { detail: 0 });
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it("redimensionar clampada a posição escolhida; padrão acompanha", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ x: 296, y: 516, collapsed: false, edge: "right" })
    );
    const { unmount } = render(<Harness onPrimary={vi.fn()} />);
    let float = screen.getByTestId("float");
    setViewport(320, 568);
    fireEvent(window, new Event("resize"));
    expect(float.style.left).toBe("256px"); // 320-8-56, sem corte a 320
    expect(float.style.top).toBe("444px"); // 568-68-56
    unmount();

    window.localStorage.clear();
    setViewport(360, 640);
    render(<Harness onPrimary={vi.fn()} />);
    float = screen.getByTestId("float");
    setViewport(320, 568);
    fireEvent(window, new Event("resize"));
    expect(float.style.left).toBe("248px"); // padrão recalculado
    expect(float.style.top).toBe("420px");
  });
});

describe("Buscar (pílula do celular)", () => {
  it("toque abre a busca; arrastar move sem abrir; Ctrl+K segue abrindo", () => {
    render(<GlobalSearch />);
    const pill = screen.getByTestId("global-search-pill");
    // Padrão de hoje: esquerda 12, acima da barra (640-44-76=520).
    expect(pill.style.left).toBe("12px");
    expect(pill.style.top).toBe("520px");

    drag(pill, 68, 542, 168, 442);
    expect(screen.queryByRole("dialog", { name: "Busca global" })).toBeNull();
    expect(pill.style.left).toBe("112px");
    expect(
      JSON.parse(
        window.localStorage.getItem("plutao:floating:global-search:v1") ??
          "{}"
      )
    ).toMatchObject({ x: 112, y: 420, collapsed: false });

    tap(pill, 168, 442);
    expect(
      screen.getByRole("dialog", { name: "Busca global" })
    ).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Busca global" })).toBeNull();

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(
      screen.getByRole("dialog", { name: "Busca global" })
    ).toBeTruthy();
  });

  it("empurrar para a esquerda recolhe só com ícone; toque reabre", () => {
    render(<GlobalSearch />);
    const pill = screen.getByTestId("global-search-pill");
    drag(pill, 68, 542, -400, 542);
    expect(pill.dataset.collapsed).toBe("true");
    expect(pill.style.left).toBe("0px");
    expect(screen.queryByRole("dialog", { name: "Busca global" })).toBeNull();
    tap(pill, 22, 542);
    expect(pill.dataset.collapsed).toBeUndefined();
    expect(screen.queryByRole("dialog", { name: "Busca global" })).toBeNull();
    tap(pill, 68, 542);
    expect(
      screen.getByRole("dialog", { name: "Busca global" })
    ).toBeTruthy();
  });
});

describe("Orbe de voz", () => {
  it("toque abre o painel; recolher pelo painel fecha; toque reabre", async () => {
    render(<NixVoiceOrb />);
    const orb = screen.getByTestId("nix-voice-orb");
    expect(orb.parentElement!.style.left).toBe("288px");
    expect(orb.parentElement!.style.top).toBe("492px");

    await act(async () => {
      tap(orb, 316, 520);
    });
    expect(screen.getByTestId("nix-voice-panel")).toBeTruthy();

    fireEvent.click(screen.getByTestId("nix-voice-collapse-action"));
    expect(screen.queryByTestId("nix-voice-panel")).toBeNull();
    expect(orb.dataset.collapsed).toBe("true");
    expect(orb.parentElement!.style.left).toBe("316px");

    tap(orb, 338, 520);
    expect(orb.dataset.collapsed).toBeUndefined();
    expect(screen.queryByTestId("nix-voice-panel")).toBeNull();

    await act(async () => {
      tap(orb, 316, 520);
    });
    expect(screen.getByTestId("nix-voice-panel")).toBeTruthy();
  });

  it("arrastar a orbe não abre nem fecha o painel", () => {
    render(<NixVoiceOrb />);
    const orb = screen.getByTestId("nix-voice-orb");
    drag(orb, 316, 520, 116, 320);
    expect(screen.queryByTestId("nix-voice-panel")).toBeNull();
    expect(orb.parentElement!.style.left).toBe("88px");
    expect(orb.parentElement!.style.top).toBe("292px");
  });

  it("segue oculta no /chat (voz no compositor)", () => {
    pathnameRef.current = "/chat";
    render(<NixVoiceOrb />);
    expect(screen.queryByTestId("nix-voice-orb")).toBeNull();
  });

  it("desktop: padrão no canto e arrastar com mouse sem clicar", () => {
    setViewport(1280, 800);
    render(<NixVoiceOrb />);
    const orb = screen.getByTestId("nix-voice-orb");
    expect(orb.parentElement!.style.left).toBe("1200px"); // 1280-56-24
    expect(orb.parentElement!.style.top).toBe("720px"); // 800-56-24
    drag(orb, 1228, 748, 628, 348, "mouse");
    expect(screen.queryByTestId("nix-voice-panel")).toBeNull();
    expect(orb.parentElement!.style.left).toBe("600px");
    expect(orb.parentElement!.style.top).toBe("320px");
  });
});
