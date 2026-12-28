/**
 * UI moldável (Telegram Dictator / Loom) — rascunho de aparência com
 * prévia antes de aplicar e desfazer depois de aplicar.
 *
 * PURO (sem React, sem DOM, sem rede): a tela edita um RASCUNHO, a prévia
 * mostra o rascunho isolado e nada muda no app nem na conta até "Aplicar".
 * Aplicar guarda o snapshot anterior numa pilha de undo (limitada); desfazer
 * devolve o snapshot anterior para a tela persistir e reaplicar.
 */

import {
  ACCENT_PRESETS,
  type AccentPreference,
  type FontScalePreference,
  type ThemePreference,
} from "./personalization";
import { paletteMeta, type PaletteId } from "./palettes";

export type AppearanceSnapshot = {
  theme: ThemePreference;
  /** null = destaque padrão da paleta/tema. */
  accent: AccentPreference | null;
  fontScale: FontScalePreference;
  palette: PaletteId;
};

export type AppearanceField = keyof AppearanceSnapshot;

export const APPEARANCE_FIELD_LABELS: Record<AppearanceField, string> = {
  theme: "Tema",
  accent: "Cor de destaque",
  fontScale: "Tamanho da fonte",
  palette: "Paleta",
};

const THEME_LABELS: Record<ThemePreference, string> = {
  dark: "Escuro",
  light: "Claro",
  system: "Sistema",
};

const FONT_SCALE_LABELS: Record<FontScalePreference, string> = {
  small: "Pequena",
  default: "Padrão",
  large: "Grande",
  xlarge: "Extra grande",
};

export function appearanceValueLabel(field: AppearanceField, snapshot: AppearanceSnapshot): string {
  switch (field) {
    case "theme":
      return THEME_LABELS[snapshot.theme];
    case "accent":
      return snapshot.accent ? ACCENT_PRESETS[snapshot.accent].label : "Padrão do tema";
    case "fontScale":
      return FONT_SCALE_LABELS[snapshot.fontScale];
    case "palette":
      return paletteMeta(snapshot.palette).label;
  }
}

export type AppearanceChange = {
  field: AppearanceField;
  label: string;
  from: string;
  to: string;
};

/** Diferenças rascunho × aplicado, na ordem estável dos campos. */
export function appearanceChanges(
  applied: AppearanceSnapshot,
  draft: AppearanceSnapshot
): AppearanceChange[] {
  const fields: AppearanceField[] = ["palette", "theme", "accent", "fontScale"];
  return fields
    .filter((field) => applied[field] !== draft[field])
    .map((field) => ({
      field,
      label: APPEARANCE_FIELD_LABELS[field],
      from: appearanceValueLabel(field, applied),
      to: appearanceValueLabel(field, draft),
    }));
}

export function sameAppearance(a: AppearanceSnapshot, b: AppearanceSnapshot): boolean {
  return appearanceChanges(a, b).length === 0;
}

/** Teto da pilha de undo: memória da sessão, não histórico permanente. */
export const MAX_APPEARANCE_UNDO = 5;

/**
 * Registra um "Aplicar": o snapshot ANTERIOR entra na pilha (o mais recente
 * por último). Aplicar sem mudança não polui a pilha.
 */
export function pushAppearanceUndo(
  stack: AppearanceSnapshot[],
  previous: AppearanceSnapshot,
  next: AppearanceSnapshot
): AppearanceSnapshot[] {
  if (sameAppearance(previous, next)) return stack;
  return [...stack, previous].slice(-MAX_APPEARANCE_UNDO);
}

/** Snapshot que o "Desfazer" deve restaurar, ou null sem nada a desfazer. */
export function peekAppearanceUndo(stack: AppearanceSnapshot[]): AppearanceSnapshot | null {
  return stack.length > 0 ? stack[stack.length - 1] : null;
}

export function popAppearanceUndo(stack: AppearanceSnapshot[]): AppearanceSnapshot[] {
  return stack.slice(0, -1);
}
