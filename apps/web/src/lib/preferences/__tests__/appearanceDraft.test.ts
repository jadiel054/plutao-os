import { describe, expect, it } from "vitest";
import {
  MAX_APPEARANCE_UNDO,
  appearanceChanges,
  peekAppearanceUndo,
  popAppearanceUndo,
  pushAppearanceUndo,
  sameAppearance,
  type AppearanceSnapshot,
} from "../appearanceDraft";
import { mergePreferencePatch, sanitizeAppearance } from "../personalization";
import { mergeAppearance } from "@/lib/appearance";

const base: AppearanceSnapshot = {
  theme: "dark",
  accent: null,
  fontScale: "default",
  palette: "noite-indigo",
};

describe("UI moldável — rascunho, prévia e undo", () => {
  it("sem mudança não há diff nem entrada na pilha de undo", () => {
    expect(appearanceChanges(base, { ...base })).toEqual([]);
    expect(sameAppearance(base, { ...base })).toBe(true);
    expect(pushAppearanceUndo([], base, { ...base })).toEqual([]);
  });

  it("diff lista campo a campo com rótulos legíveis (inclusive limpar destaque)", () => {
    const draft: AppearanceSnapshot = {
      theme: "light",
      accent: "violeta",
      fontScale: "large",
      palette: "papel-quente",
    };
    expect(appearanceChanges(base, draft)).toEqual([
      { field: "palette", label: "Paleta", from: "Noite Índigo", to: "Papel Quente" },
      { field: "theme", label: "Tema", from: "Escuro", to: "Claro" },
      { field: "accent", label: "Cor de destaque", from: "Padrão do tema", to: "Violeta" },
      { field: "fontScale", label: "Tamanho da fonte", from: "Padrão", to: "Grande" },
    ]);
    expect(appearanceChanges(draft, base)).toContainEqual({
      field: "accent",
      label: "Cor de destaque",
      from: "Violeta",
      to: "Padrão do tema",
    });
  });

  it("undo restaura na ordem inversa e respeita o teto da pilha", () => {
    let stack: AppearanceSnapshot[] = [];
    let current = base;
    for (let i = 0; i < MAX_APPEARANCE_UNDO + 2; i++) {
      const next = { ...current, fontScale: i % 2 ? ("default" as const) : ("large" as const) };
      stack = pushAppearanceUndo(stack, current, next);
      current = next;
    }
    expect(stack).toHaveLength(MAX_APPEARANCE_UNDO);
    const target = peekAppearanceUndo(stack);
    expect(target).not.toBeNull();
    expect(sameAppearance(target!, current)).toBe(false);
    expect(popAppearanceUndo(stack)).toHaveLength(MAX_APPEARANCE_UNDO - 1);
    expect(peekAppearanceUndo([])).toBeNull();
  });

  it("accent null limpa o destaque no servidor e no aparelho (undo p/ padrão)", () => {
    expect(sanitizeAppearance({ accent: null })).toEqual({ ok: true, value: { accent: null } });
    // Fora da allowlist continua inválido — null é o único "limpar".
    expect(sanitizeAppearance({ accent: "#ff0000" }).ok).toBe(false);
    const merged = mergePreferencePatch(
      { appearance: { theme: "dark", accent: "violeta" } },
      { appearance: { accent: null } }
    );
    expect(merged.appearance).toEqual({ theme: "dark", accent: null });
    expect(mergeAppearance({ accent: "violeta", theme: "dark" }, { accent: null })).toEqual({
      theme: "dark",
    });
    // Regressão: escrita sem accent preserva o destaque existente.
    expect(mergeAppearance({ accent: "violeta" }, { fontScale: "large" })).toEqual({
      accent: "violeta",
      fontScale: "large",
    });
  });
});
