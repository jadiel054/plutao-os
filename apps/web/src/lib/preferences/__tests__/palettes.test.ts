import { describe, expect, it } from "vitest";
import { DEFAULT_PALETTE, PALETTES, isPaletteId, paletteMeta } from "../palettes";
import { sanitizeAppearance } from "../personalization";
import { mergeAppearance } from "@/lib/appearance";

describe("paletas da fundação visual", () => {
  it("são 7 pré-instaladas, padrão noite índigo + âmbar", () => {
    expect(PALETTES).toHaveLength(7);
    expect(DEFAULT_PALETTE).toBe("noite-indigo");
    expect(paletteMeta(DEFAULT_PALETTE).label).toBe("Noite Índigo");
    expect(PALETTES.map((p) => p.id)).toContain("grafite-orbital");
    expect(PALETTES.map((p) => p.id)).toContain("papel-quente");
  });

  it("ids únicos e amostras completas para o seletor", () => {
    expect(new Set(PALETTES.map((p) => p.id)).size).toBe(7);
    for (const p of PALETTES) {
      expect(p.swatches).toHaveLength(4);
      expect(["dark", "light"]).toContain(p.mode);
    }
    expect(paletteMeta("papel-quente").mode).toBe("light");
  });

  it("allowlist rejeita id arbitrário", () => {
    expect(isPaletteId("noite-indigo")).toBe(true);
    expect(isPaletteId("#ff0000")).toBe(false);
    expect(isPaletteId("")).toBe(false);
    expect(isPaletteId(null)).toBe(false);
  });

  it("sanitizeAppearance aceita paleta válida e rejeita inválida", () => {
    expect(sanitizeAppearance({ palette: "oceano-noturno" })).toEqual({
      ok: true,
      value: { palette: "oceano-noturno" },
    });
    expect(sanitizeAppearance({ palette: "inventada" }).ok).toBe(false);
    // Campo independente: paleta não apaga fonte/tema.
    expect(sanitizeAppearance({ fontScale: "large", palette: "areia-clara" })).toEqual({
      ok: true,
      value: { fontScale: "large", palette: "areia-clara" },
    });
  });

  it("mergeAppearance preserva paleta e rejeita inválida", () => {
    expect(mergeAppearance({ palette: "vinho-eclipse" }, { fontScale: "small" })).toEqual({
      palette: "vinho-eclipse",
      fontScale: "small",
    });
    expect(mergeAppearance({}, { palette: "x" as never })).toEqual({});
  });
});
