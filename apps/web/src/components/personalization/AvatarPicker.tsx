"use client";

import { PersonaAvatar } from "@/components/personalization/PersonaAvatar";
import {
  PERSONA_AVATARS,
  PERSONA_AVATAR_IDS,
  type PersonaAvatarCategory,
  type PersonaAvatarId,
} from "@/lib/preferences/personalization";

const CATEGORIES: PersonaAvatarCategory[] = ["Robôs", "Androides", "Personagens", "Mascotes"];

/**
 * Seletor do catálogo de avatares, organizado por categoria.
 * App/APK e navegador mobile: grade de 4 colunas com toque ≥44px;
 * desktop: 6 colunas com hover. Imagens em lazy loading — o celular
 * fraco não baixa as 24 de uma vez fora da tela.
 */
export function AvatarPicker({
  value,
  onChange,
  compact = false,
}: {
  value: PersonaAvatarId;
  onChange: (id: PersonaAvatarId) => void;
  compact?: boolean;
}) {
  return (
    <div className="space-y-4">
      {CATEGORIES.map((category) => (
        <fieldset key={category}>
          <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
            {category}
          </legend>
          <div className={`grid grid-cols-4 gap-2 ${compact ? "sm:grid-cols-6" : "sm:grid-cols-6"}`}>
            {PERSONA_AVATAR_IDS.filter((id) => PERSONA_AVATARS[id].category === category).map(
              (id) => {
                const preset = PERSONA_AVATARS[id];
                const selected = value === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`Avatar ${preset.label} — ${preset.description}`}
                    title={`${preset.label} — ${preset.description}`}
                    onClick={() => onChange(id)}
                    className={`flex min-h-11 flex-col items-center gap-1.5 rounded-2xl border px-1 py-2.5 text-center transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--selo)] ${
                      selected
                        ? "border-[var(--selo)] bg-[var(--selo)]/10"
                        : "border-[var(--border)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <PersonaAvatar avatar={id} size={compact ? 40 : 52} state={selected ? "idle" : undefined} />
                    <span className="w-full truncate text-[11px] font-medium text-[var(--text-primary)]">
                      {preset.label}
                    </span>
                  </button>
                );
              }
            )}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
