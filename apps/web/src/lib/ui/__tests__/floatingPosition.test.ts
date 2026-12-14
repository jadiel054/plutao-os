/**
 * Geometria dos flutuantes arrastáveis (fatia B): limiar arrastar×tocar,
 * clamp com reserva da barra inferior, recolher só empurrando contra a
 * borda, reabrir na posição salva e formato persistido tolerante.
 */
import { describe, expect, it } from "vitest";
import {
  clampFloatingPosition,
  collapseEdgeOnDrop,
  collapsedFloatingPosition,
  dragThresholdFor,
  exceedsDragThreshold,
  expandedFloatingPosition,
  nearestEdge,
  parseStoredFloatingState,
  serializeFloatingState,
} from "@/lib/ui/floatingPosition";

// Celular 360×640: margem 8, reserva inferior 68 (barra) — como o hook.
const VIEWPORT = { width: 360, height: 640 };
const INSETS = { top: 8, right: 8, bottom: 68, left: 8 };
const ORB = { width: 56, height: 56 };

describe("limiar arrastar × tocar", () => {
  it("mouse tem limiar menor que toque (jitter do dedo)", () => {
    expect(dragThresholdFor("mouse")).toBe(5);
    expect(dragThresholdFor("touch")).toBe(10);
    expect(dragThresholdFor("pen")).toBe(10);
    expect(dragThresholdFor(undefined)).toBe(10);
  });

  it("no limiar ainda é toque; acima vira arrastar", () => {
    expect(exceedsDragThreshold(3, 4, 5)).toBe(false); // hypot = 5
    expect(exceedsDragThreshold(6, 0, 5)).toBe(true);
    expect(exceedsDragThreshold(0, 10, 10)).toBe(false);
    expect(exceedsDragThreshold(8, 8, 10)).toBe(true);
    expect(exceedsDragThreshold(0, 0, 10)).toBe(false);
  });
});

describe("clamp dentro da viewport", () => {
  it("não cobre a barra inferior nem sai pelos lados/topo", () => {
    expect(
      clampFloatingPosition({ x: 9999, y: 9999 }, ORB, VIEWPORT, INSETS)
    ).toEqual({ x: 360 - 8 - 56, y: 640 - 68 - 56 });
    expect(
      clampFloatingPosition({ x: -500, y: -500 }, ORB, VIEWPORT, INSETS)
    ).toEqual({ x: 8, y: 8 });
  });

  it("posição válida passa intacta", () => {
    expect(
      clampFloatingPosition({ x: 100, y: 200 }, ORB, VIEWPORT, INSETS)
    ).toEqual({ x: 100, y: 200 });
  });

  it("320px: orbe e pílula cabem sem corte", () => {
    const narrow = { width: 320, height: 568 };
    const orb = clampFloatingPosition({ x: 9999, y: 9999 }, ORB, narrow, INSETS);
    expect(orb.x + ORB.width).toBeLessThanOrEqual(320 - 8);
    const pill = clampFloatingPosition(
      { x: 9999, y: 9999 },
      { width: 112, height: 44 },
      narrow,
      INSETS
    );
    expect(pill.x).toBe(320 - 8 - 112);
    expect(pill.y + 44).toBe(568 - 68);
  });

  it("viewport menor que os insets: encosta no início, não some", () => {
    expect(
      clampFloatingPosition(
        { x: 50, y: 50 },
        ORB,
        { width: 60, height: 100 },
        INSETS
      )
    ).toEqual({ x: 8, y: 8 });
  });
});

describe("recolher para a borda", () => {
  it("encosta flush mantendo a altura clampada e alvo ≥44", () => {
    const collapsed = { width: 44, height: 56 };
    const flush = { ...INSETS, left: 0, right: 0 };
    expect(
      collapsedFloatingPosition({ x: 296, y: 300 }, collapsed, VIEWPORT, flush, "right")
    ).toEqual({ x: 360 - 44, y: 300 });
    expect(
      collapsedFloatingPosition({ x: 8, y: 9999 }, collapsed, VIEWPORT, flush, "left")
    ).toEqual({ x: 0, y: 640 - 68 - 56 });
  });

  it("só recolhe empurrando contra a borda, não soltando perto dela", () => {
    const maxX = 360 - 8 - 56;
    // Soltar na posição padrão (encostada na margem) NÃO recolhe.
    expect(
      collapseEdgeOnDrop({ x: maxX, y: 500 }, ORB, VIEWPORT, INSETS)
    ).toBeNull();
    expect(
      collapseEdgeOnDrop({ x: 8, y: 500 }, ORB, VIEWPORT, INSETS)
    ).toBeNull();
    // Empurrar 24px além do limite recolhe naquela borda.
    expect(
      collapseEdgeOnDrop({ x: maxX + 24, y: 500 }, ORB, VIEWPORT, INSETS)
    ).toBe("right");
    expect(
      collapseEdgeOnDrop({ x: 8 - 24, y: 500 }, ORB, VIEWPORT, INSETS)
    ).toBe("left");
    expect(
      collapseEdgeOnDrop({ x: maxX + 23, y: 500 }, ORB, VIEWPORT, INSETS)
    ).toBeNull();
  });

  it("borda mais próxima pelo centro", () => {
    expect(nearestEdge({ x: 8, y: 0 }, ORB, 360)).toBe("left");
    expect(nearestEdge({ x: 296, y: 0 }, ORB, 360)).toBe("right");
  });
});

describe("reabrir e posição salva", () => {
  it("reabre na posição salva, clampada à viewport atual", () => {
    expect(
      expandedFloatingPosition(
        { x: 1000, y: 1000, collapsed: true, edge: "right" },
        300,
        ORB,
        VIEWPORT,
        INSETS,
        "right"
      )
    ).toEqual({ x: 296, y: 516 });
  });

  it("sem posição salva, reabre na margem da borda, mesma altura", () => {
    expect(
      expandedFloatingPosition(null, 300, ORB, VIEWPORT, INSETS, "left")
    ).toEqual({ x: 8, y: 300 });
    expect(
      expandedFloatingPosition(null, 300, ORB, VIEWPORT, INSETS, "right")
    ).toEqual({ x: 296, y: 300 });
  });

  it("round-trip do formato salvo", () => {
    const state = { x: 120, y: 240, collapsed: true, edge: "left" as const };
    expect(parseStoredFloatingState(serializeFloatingState(state))).toEqual(
      state
    );
  });

  it("formato inválido/antigo vira null (volta ao padrão)", () => {
    expect(parseStoredFloatingState(null)).toBeNull();
    expect(parseStoredFloatingState("")).toBeNull();
    expect(parseStoredFloatingState("não-json")).toBeNull();
    expect(parseStoredFloatingState('{"x":"a","y":1}')).toBeNull();
    expect(parseStoredFloatingState('{"x":1}')).toBeNull();
    expect(parseStoredFloatingState('{"x":1e999,"y":1}')).toBeNull();
    // Campos extras/ausentes tolerados com padrões seguros.
    expect(parseStoredFloatingState('{"x":1,"y":2}')).toEqual({
      x: 1,
      y: 2,
      collapsed: false,
      edge: "right",
    });
  });
});
