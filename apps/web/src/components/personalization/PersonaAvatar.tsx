"use client";

import { PERSONA_AVATARS, type PersonaAvatarId } from "@/lib/preferences/personalization";

type Props = {
  avatar: PersonaAvatarId | null | undefined;
  size?: number;
  className?: string;
  /** Inicial do nome (usada quando não há preset válido). */
  fallbackLabel?: string;
};

/**
 * Avatar do agente/persona — SEMPRE um preset local (allowlist), nunca uma
 * URL externa. Sem preset válido, mostra a inicial do nome.
 */
export function PersonaAvatar({ avatar, size = 40, className = "", fallbackLabel }: Props) {
  const preset = avatar ? PERSONA_AVATARS[avatar] : null;
  const initial = (fallbackLabel ?? "N").trim().charAt(0).toUpperCase() || "N";
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-2xl border border-[var(--border)] ${className}`}
      style={{
        width: size,
        height: size,
        background: preset ? `${preset.hex}1f` : "var(--surface)",
        color: preset ? preset.hex : "var(--text-primary)",
        fontSize: Math.round(size * 0.42),
        lineHeight: 1,
      }}
      aria-hidden
    >
      {preset ? preset.glyph : initial}
    </span>
  );
}
