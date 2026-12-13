/**
 * Paletas pré-instaladas da fundação visual (UX fatia 0, aprovadas no
 * protótipo em 2026-12-13). Identidade padrão: noite índigo + âmbar.
 *
 * Cada paleta define os tokens completos em `globals.css` sob
 * `html[data-palette="<id>"]`; aqui fica só o catálogo (allowlist) usado
 * pelo seletor, pela validação no servidor e pelos testes. Nunca aceitar
 * id/hex arbitrário do cliente.
 */

export type PaletteId =
  | "noite-indigo"
  | "grafite-orbital"
  | "papel-quente"
  | "floresta-profunda"
  | "oceano-noturno"
  | "vinho-eclipse"
  | "areia-clara";

export type PaletteMeta = {
  id: PaletteId;
  label: string;
  description: string;
  mode: "dark" | "light";
  /** Amostras para o card do seletor: [fundo, superfície, acento, texto]. */
  swatches: [string, string, string, string];
};

export const DEFAULT_PALETTE: PaletteId = "noite-indigo";

export const PALETTES: PaletteMeta[] = [
  {
    id: "noite-indigo",
    label: "Noite Índigo",
    description: "Identidade padrão · índigo profundo com âmbar",
    mode: "dark",
    swatches: ["#0A0E1F", "#171E3D", "#F2B857", "#E9ECF8"],
  },
  {
    id: "grafite-orbital",
    label: "Grafite Orbital",
    description: "Grafite neutro com verde orbital",
    mode: "dark",
    swatches: ["#0B0E0C", "#1F3D33", "#3DBE82", "#E8F0EC"],
  },
  {
    id: "papel-quente",
    label: "Papel Quente",
    description: "Claro quente, leitura diurna",
    mode: "light",
    swatches: ["#F7F1E6", "#FFFDF8", "#B45309", "#2B2118"],
  },
  {
    id: "floresta-profunda",
    label: "Floresta Profunda",
    description: "Verde escuro fechado, acento lima",
    mode: "dark",
    swatches: ["#07130D", "#123324", "#A3E635", "#E7F5EA"],
  },
  {
    id: "oceano-noturno",
    label: "Oceano Noturno",
    description: "Azul petróleo com ciano",
    mode: "dark",
    swatches: ["#04121E", "#0C2A3F", "#22D3EE", "#E6F4FA"],
  },
  {
    id: "vinho-eclipse",
    label: "Vinho Eclipse",
    description: "Roxo-vinho escuro com rosa",
    mode: "dark",
    swatches: ["#160A1C", "#2E1738", "#F472B6", "#F6EAF7"],
  },
  {
    id: "areia-clara",
    label: "Areia Clara",
    description: "Claro neutro com terracota",
    mode: "light",
    swatches: ["#F4EFE8", "#FFFFFF", "#C2410C", "#292524"],
  },
];

export const PALETTE_IDS = PALETTES.map((p) => p.id) as PaletteId[];

export function isPaletteId(v: unknown): v is PaletteId {
  return typeof v === "string" && (PALETTE_IDS as string[]).includes(v);
}

export function paletteMeta(id: PaletteId): PaletteMeta {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0];
}
