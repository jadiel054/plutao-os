"use client";

import { useCallback, useEffect, useState } from "react";
import { SettingsAppearanceSection } from "@/components/SettingsAppearanceSection";
import {
  ACCENT_PRESETS,
  ACCENTS,
  isAccent,
  isFontScale,
  isTheme,
  type AccentPreference,
  type FontScalePreference,
  type ThemePreference,
} from "@/lib/preferences/personalization";
import { fetchPreferences, patchPreferences } from "@/lib/preferences/client";
import { applyFontScale, readAppearancePrefs, writeAppearancePrefs } from "@/lib/appearance";
import { DEFAULT_PALETTE, isPaletteId, type PaletteId } from "@/lib/preferences/palettes";

type Props = {
  onNotify: (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;
};

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; description: string }> = [
  { value: "dark", label: "Escuro", description: "Base padrão do Plutão" },
  { value: "light", label: "Claro", description: "Alto contraste em ambientes iluminados" },
  { value: "system", label: "Sistema", description: "Segue a preferência do dispositivo" },
];

export function AppearancePersonalization({ onNotify }: Props) {
  const [theme, setTheme] = useState<ThemePreference>("dark");
  const [accent, setAccent] = useState<AccentPreference | null>(null);
  const [fontScale, setFontScaleState] = useState<FontScalePreference>("default");
  const [palette, setPaletteState] = useState<PaletteId>(DEFAULT_PALETTE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const local = readAppearancePrefs();
      const stored = await fetchPreferences();
      if (cancelled) return;
      const appearance = stored?.appearance;
      const nextTheme = isTheme(appearance?.theme) ? appearance.theme : isTheme(local.theme) ? local.theme : "dark";
      const nextAccent = isAccent(appearance?.accent)
        ? appearance.accent
        : isAccent(local.accent)
          ? local.accent
          : null;
      const nextScale = isFontScale(appearance?.fontScale)
        ? appearance.fontScale
        : isFontScale(local.fontScale)
          ? local.fontScale
          : "default";
      const nextPalette = isPaletteId(appearance?.palette)
        ? appearance.palette
        : isPaletteId(local.palette)
          ? local.palette
          : DEFAULT_PALETTE;
      setPaletteState(nextPalette);
      setTheme(nextTheme);
      setAccent(nextAccent);
      setFontScaleState(nextScale);
      // Aplica imediatamente (tema/acento/fonte) sem exigir reload.
      writeAppearancePrefs({ theme: nextTheme, fontScale: nextScale, palette: nextPalette, ...(nextAccent ? { accent: nextAccent } : {}) });
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = useCallback(
    async (partial: { theme?: ThemePreference; accent?: AccentPreference | null; fontScale?: FontScalePreference; palette?: PaletteId }) => {
      setSaving(true);
      try {
        const res = await patchPreferences({ appearance: partial });
        if (!res.ok) {
          onNotify(res.error, "error", "Aparência");
          return;
        }
        onNotify("Aparência atualizada", "success", "Aparência");
      } finally {
        setSaving(false);
      }
    },
    [onNotify]
  );

  const handleTheme = (value: ThemePreference) => {
    setTheme(value);
    writeAppearancePrefs({ theme: value });
    void persist({ theme: value });
  };

  const handleAccent = (value: AccentPreference | null) => {
    setAccent(value);
    writeAppearancePrefs({ ...(value ? { accent: value } : {}) });
    if (!value) {
      // Restaura o destaque padrão do tema.
      if (typeof document !== "undefined") document.documentElement.style.removeProperty("--selo");
    }
    void persist({ accent: value });
  };

  const handlePalette = (value: PaletteId) => {
    setPaletteState(value);
    writeAppearancePrefs({ palette: value });
    void persist({ palette: value });
  };

  const handleFontScale = (value: FontScalePreference) => {
    setFontScaleState(value);
    applyFontScale(value);
    writeAppearancePrefs({ fontScale: value });
    void persist({ fontScale: value });
  };

  if (loading) {
    return (
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <p className="text-xs font-mono text-[var(--text-muted)]">Carregando aparência…</p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6 space-y-5">
        <div className="border-b border-[var(--border)] pb-3">
          <h2 className="text-base font-semibold">Tema</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Escolha entre claro, escuro ou seguir o sistema. O tema é aplicado na hora e salvo na sua conta.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {THEME_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={saving}
              aria-pressed={theme === option.value}
              onClick={() => handleTheme(option.value)}
              className={`rounded-xl border px-4 py-3 text-left transition disabled:opacity-50 ${
                theme === option.value
                  ? "border-[var(--selo)] bg-[var(--selo)]/10 text-[var(--selo)]"
                  : "border-[var(--border)] bg-[var(--base)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
              }`}
            >
              <span className="block text-sm font-semibold">{option.label}</span>
              <span className="mt-1 block text-[10px] opacity-80">{option.description}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6 space-y-4">
        <div className="border-b border-[var(--border)] pb-3">
          <h2 className="text-base font-semibold">Cor de destaque</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Só presets aprovados — nada de valores livres, que abririam porta para injeção de CSS.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {ACCENTS.map((value) => {
            const preset = ACCENT_PRESETS[value];
            const selected = accent === value;
            return (
              <button
                key={value}
                type="button"
                disabled={saving}
                aria-pressed={selected}
                onClick={() => handleAccent(value)}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition disabled:opacity-50 ${
                  selected
                    ? "border-[var(--selo)] bg-[var(--selo)]/10 text-[var(--text-primary)]"
                    : "border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                }`}
              >
                <span
                  className="h-4 w-4 rounded-full border border-[var(--border)]"
                  style={{ background: preset.hex }}
                  aria-hidden
                />
                {preset.label}
              </button>
            );
          })}
          <button
            type="button"
            disabled={saving || accent === null}
            onClick={() => handleAccent(null)}
            className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-muted)] disabled:opacity-40"
          >
            Padrão do tema
          </button>
        </div>
      </section>

      <SettingsAppearanceSection fontScale={fontScale} setFontScale={handleFontScale} palette={palette} setPalette={handlePalette} />
    </div>
  );
}
