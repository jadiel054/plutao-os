/**
 * Biblioteca visual local de avatares de robôs para bots.
 *
 * 14 avatares (7 com apresentação feminina, 7 masculina), com identidade
 * consistente com o Plutão (tons frios, visor luminoso) e silhuetas distintas
 * para reconhecimento rápido. Renderização em `components/bots/robotAvatars.tsx`;
 * aqui fica o catálogo tipado usado por UI e validação (server-side).
 */

export type BotAvatarPresentation = "feminina" | "masculina";

export type BotAvatarLibraryEntry = {
  id: string;
  label: string;
  presentation: BotAvatarPresentation;
  /** Cor primária do visor — consistência visual do conjunto. */
  accent: string;
};

export const BOT_AVATAR_LIBRARY: readonly BotAvatarLibraryEntry[] = [
  { id: "aurora", label: "Aurora", presentation: "feminina", accent: "#7dd3fc" },
  { id: "nova", label: "Nova", presentation: "feminina", accent: "#c4b5fd" },
  { id: "lumi", label: "Lumi", presentation: "feminina", accent: "#f9a8d4" },
  { id: "vela", label: "Vela", presentation: "feminina", accent: "#5eead4" },
  { id: "iris", label: "Íris", presentation: "feminina", accent: "#fde68a" },
  { id: "cyra", label: "Cyra", presentation: "feminina", accent: "#93c5fd" },
  { id: "juno", label: "Juno", presentation: "feminina", accent: "#fda4af" },
  { id: "atlas", label: "Atlas", presentation: "masculina", accent: "#38bdf8" },
  { id: "orion", label: "Orion", presentation: "masculina", accent: "#818cf8" },
  { id: "dex", label: "Dex", presentation: "masculina", accent: "#34d399" },
  { id: "kilo", label: "Kilo", presentation: "masculina", accent: "#fbbf24" },
  { id: "ruido", label: "Ruído", presentation: "masculina", accent: "#f87171" },
  { id: "titan", label: "Titan", presentation: "masculina", accent: "#a5b4fc" },
  { id: "zephyr", label: "Zephyr", presentation: "masculina", accent: "#2dd4bf" },
] as const;

export const BOT_AVATAR_IDS: readonly string[] = BOT_AVATAR_LIBRARY.map((entry) => entry.id);

export function isBotAvatarId(value: unknown): value is string {
  return typeof value === "string" && BOT_AVATAR_IDS.includes(value);
}

/** Normaliza `avatar` vindo do cliente: id da biblioteca ou emoji curto (<= 8). */
export function normalizeBotAvatar(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (isBotAvatarId(trimmed)) return trimmed;
  return [...trimmed].length <= 8 ? trimmed : null;
}
