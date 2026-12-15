"use client";

import {
  PERSONA_AVATARS,
  resolvePersonaAvatarId,
  type PersonaAvatarId,
} from "@/lib/preferences/personalization";

/**
 * Estado vivo do avatar — animação por código sobre a imagem base,
 * nunca GIF: flutuar no repouso, acenar ao abrir, anel girando ao
 * pensar, pulso ao falar, respiro ao ouvir, apagado quando mutado.
 * `prefers-reduced-motion` desliga tudo no CSS.
 */
export type PersonaAvatarState =
  | "idle"
  | "wave"
  | "listening"
  | "thinking"
  | "speaking"
  | "muted";

type Props = {
  avatar: PersonaAvatarId | string | null | undefined;
  size?: number;
  className?: string;
  /** Inicial do nome (usada quando não há preset válido). */
  fallbackLabel?: string;
  /** Sem estado = imagem estática (seletores, listas). */
  state?: PersonaAvatarState;
};

/**
 * Avatar do agente/persona — SEMPRE um preset local do catálogo
 * (allowlist), nunca uma URL externa. Sem preset válido, mostra a
 * inicial do nome.
 */
export function PersonaAvatar({ avatar, size = 40, className = "", fallbackLabel, state }: Props) {
  const id = resolvePersonaAvatarId(avatar);
  const preset = id ? PERSONA_AVATARS[id] : null;
  const initial = (fallbackLabel ?? "N").trim().charAt(0).toUpperCase() || "N";

  if (!preset) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--border)] ${className}`}
        style={{
          width: size,
          height: size,
          background: "var(--surface)",
          color: "var(--text-primary)",
          fontSize: Math.round(size * 0.42),
          lineHeight: 1,
        }}
        aria-hidden
      >
        {initial}
      </span>
    );
  }

  return (
    <span
      className={`plutao-avatar ${state ? `plutao-avatar--${state}` : ""} ${className}`}
      style={
        {
          width: size,
          height: size,
          "--avatar-accent": preset.hex,
        } as React.CSSProperties
      }
      aria-hidden
    >
      <span className="plutao-avatar__ring" />
      {/* eslint-disable-next-line @next/next/no-img-element -- preset local pequeno, sem otimizador */}
      <img
        src={preset.src}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        draggable={false}
        className="plutao-avatar__img"
      />
    </span>
  );
}
