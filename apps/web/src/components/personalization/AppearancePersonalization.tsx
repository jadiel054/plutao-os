"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { SettingsAppearanceSection } from "@/components/SettingsAppearanceSection";
import {
  ACCENT_PRESETS,
  ACCENTS,
  isAccent,
  isFontScale,
  isTheme,
  type FontScalePreference,
  type ThemePreference,
} from "@/lib/preferences/personalization";
import { fetchPreferences, patchPreferences } from "@/lib/preferences/client";
import { readAppearancePrefs, writeAppearancePrefs } from "@/lib/appearance";
import { DEFAULT_PALETTE, isPaletteId, paletteMeta } from "@/lib/preferences/palettes";
import {
  appearanceChanges,
  peekAppearanceUndo,
  popAppearanceUndo,
  pushAppearanceUndo,
  type AppearanceSnapshot,
} from "@/lib/preferences/appearanceDraft";

type Props = {
  onNotify: (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;
};

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; description: string }> = [
  { value: "dark", label: "Escuro", description: "Base padrão do Plutão" },
  { value: "light", label: "Claro", description: "Alto contraste em ambientes iluminados" },
  { value: "system", label: "Sistema", description: "Segue a preferência do dispositivo" },
];

const FONT_PREVIEW_EM: Record<FontScalePreference, string> = {
  small: "0.9em",
  default: "1em",
  large: "1.12em",
  xlarge: "1.25em",
};

/**
 * UI moldável com prévia e desfazer (fatia Telegram Dictator / Loom):
 * tocar numa opção edita só o RASCUNHO e a prévia isolada abaixo — o app e
 * a conta só mudam no "Aplicar". Depois de aplicar, "Desfazer" restaura o
 * snapshot anterior (persistindo de novo). Se salvar falhar, nada é
 * aplicado localmente e o rascunho fica na tela para tentar de novo.
 *
 * Três superfícies: toque com alvos ≥44px e prévia empilhada no
 * app/APK e navegador mobile; no desktop a prévia fica ao lado (sticky),
 * sem depender de hover em nenhuma delas.
 */
export function AppearancePersonalization({ onNotify }: Props) {
  const [applied, setApplied] = useState<AppearanceSnapshot | null>(null);
  const [draft, setDraft] = useState<AppearanceSnapshot | null>(null);
  const [undoStack, setUndoStack] = useState<AppearanceSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const local = readAppearancePrefs();
      const stored = await fetchPreferences();
      if (cancelled) return;
      const appearance = stored?.appearance;
      const snapshot: AppearanceSnapshot = {
        theme: isTheme(appearance?.theme) ? appearance.theme : isTheme(local.theme) ? local.theme : "dark",
        accent: isAccent(appearance?.accent) ? appearance.accent : isAccent(local.accent) ? local.accent : null,
        fontScale: isFontScale(appearance?.fontScale)
          ? appearance.fontScale
          : isFontScale(local.fontScale)
            ? local.fontScale
            : "default",
        palette: isPaletteId(appearance?.palette)
          ? appearance.palette
          : isPaletteId(local.palette)
            ? local.palette
            : DEFAULT_PALETTE,
      };
      setApplied(snapshot);
      setDraft(snapshot);
      // Sincroniza o aparelho com a conta (sem exigir reload).
      writeAppearancePrefs(snapshot);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const changes = useMemo(
    () => (applied && draft ? appearanceChanges(applied, draft) : []),
    [applied, draft]
  );
  const dirty = changes.length > 0;
  const undoTarget = peekAppearanceUndo(undoStack);

  /** Persiste e só então aplica no aparelho. false = nada mudou. */
  const persistAndApply = useCallback(
    async (snapshot: AppearanceSnapshot): Promise<boolean> => {
      setSaving(true);
      try {
        const res = await patchPreferences({ appearance: snapshot });
        if (!res.ok) {
          onNotify(res.error, "error", "Aparência");
          return false;
        }
        writeAppearancePrefs(snapshot);
        return true;
      } finally {
        setSaving(false);
      }
    },
    [onNotify]
  );

  const handleApply = useCallback(async () => {
    if (!applied || !draft || !dirty || saving) return;
    const previous = applied;
    if (!(await persistAndApply(draft))) return;
    setUndoStack((stack) => pushAppearanceUndo(stack, previous, draft));
    setApplied(draft);
    onNotify("Aparência aplicada — dá para desfazer aqui embaixo", "success", "Aparência");
  }, [applied, draft, dirty, saving, persistAndApply, onNotify]);

  const handleDiscard = useCallback(() => {
    if (applied) setDraft(applied);
  }, [applied]);

  const handleUndo = useCallback(async () => {
    if (!undoTarget || saving) return;
    if (!(await persistAndApply(undoTarget))) return;
    setUndoStack((stack) => popAppearanceUndo(stack));
    setApplied(undoTarget);
    setDraft(undoTarget);
    onNotify("Aparência anterior restaurada", "success", "Aparência");
  }, [undoTarget, saving, persistAndApply, onNotify]);

  const stage = useCallback((partial: Partial<AppearanceSnapshot>) => {
    setDraft((current) => (current ? { ...current, ...partial } : current));
  }, []);

  if (loading || !applied || !draft) {
    return (
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <p className="text-xs font-mono text-[var(--text-muted)]">Carregando aparência…</p>
      </section>
    );
  }

  const previewPalette = paletteMeta(draft.palette);
  const previewAccent = draft.accent ? ACCENT_PRESETS[draft.accent].hex : previewPalette.swatches[2];

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
      <div className="space-y-6">
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6 space-y-5">
          <div className="border-b border-[var(--border)] pb-3">
            <h2 className="text-base font-semibold">Tema</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              Toque para ver na prévia. Nada muda no app até você tocar em Aplicar.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                disabled={saving}
                aria-pressed={draft.theme === option.value}
                onClick={() => stage({ theme: option.value })}
                className={`min-h-11 rounded-xl border px-4 py-3 text-left transition disabled:opacity-50 ${
                  draft.theme === option.value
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
              const selected = draft.accent === value;
              return (
                <button
                  key={value}
                  type="button"
                  disabled={saving}
                  aria-pressed={selected}
                  onClick={() => stage({ accent: value })}
                  className={`flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-xs transition disabled:opacity-50 ${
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
              disabled={saving || draft.accent === null}
              aria-pressed={draft.accent === null}
              onClick={() => stage({ accent: null })}
              className="min-h-11 rounded-xl border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-muted)] disabled:opacity-40"
            >
              Padrão do tema
            </button>
          </div>
        </section>

        <SettingsAppearanceSection
          fontScale={draft.fontScale}
          setFontScale={(value) => stage({ fontScale: value })}
          palette={draft.palette}
          setPalette={(value) => stage({ palette: value })}
          draftMode
        />
      </div>

      <section
        aria-label="Prévia da aparência"
        className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-4 lg:sticky lg:top-4"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Prévia</h2>
          <span
            className={`rounded-full border px-2 py-1 text-[11px] ${
              dirty
                ? "border-[var(--selo)]/40 bg-[var(--selo)]/10 text-[var(--selo)]"
                : "border-[var(--border)] text-[var(--text-muted)]"
            }`}
          >
            {dirty ? "Ainda não aplicada" : "Como está agora"}
          </span>
        </div>

        {/* Miniatura isolada: usa só as amostras da paleta/rascunho,
            nunca as variáveis globais — o resto do app não muda. */}
        <div
          className="space-y-3 rounded-2xl border p-4"
          style={{
            background: previewPalette.swatches[0],
            borderColor: previewPalette.swatches[1],
            color: previewPalette.swatches[3],
            fontSize: FONT_PREVIEW_EM[draft.fontScale],
          }}
        >
          <div className="flex items-center gap-2">
            <span className="h-3 w-3 rounded-full" style={{ background: previewAccent }} aria-hidden />
            <span className="text-[0.85em] font-semibold">Plutão · {previewPalette.label}</span>
          </div>
          <div
            className="max-w-[88%] rounded-2xl rounded-br-md px-3 py-2 text-[0.9em]"
            style={{ background: previewAccent, color: previewPalette.swatches[0] }}
          >
            Como fica assim?
          </div>
          <div
            className="max-w-[92%] rounded-2xl rounded-bl-md px-3 py-2 text-[0.9em] leading-relaxed"
            style={{ background: previewPalette.swatches[1] }}
          >
            Assim. Só vira de verdade quando você aplicar — e dá para desfazer depois.
          </div>
          <span
            className="inline-block rounded-full px-3 py-1 text-[0.8em] font-semibold"
            style={{ background: previewAccent, color: previewPalette.swatches[0] }}
          >
            Botão de exemplo
          </span>
        </div>

        <div aria-live="polite" className="space-y-1 text-xs text-[var(--text-muted)]">
          {dirty ? (
            changes.map((change) => (
              <p key={change.field}>
                {change.label}: {change.from} → <span className="text-[var(--text-primary)]">{change.to}</span>
              </p>
            ))
          ) : (
            <p>Nenhuma mudança pendente. Toque numa opção para montar a prévia.</p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!dirty || saving}
            onClick={() => void handleApply()}
            className="min-h-11 flex-1 rounded-xl bg-[var(--selo)] px-4 py-2 text-sm font-semibold text-[var(--base)] disabled:opacity-40"
          >
            {saving ? "Aplicando…" : "Aplicar"}
          </button>
          <button
            type="button"
            disabled={!dirty || saving}
            onClick={handleDiscard}
            className="min-h-11 flex-1 rounded-xl border border-[var(--border)] px-4 py-2 text-sm text-[var(--text-secondary)] disabled:opacity-40"
          >
            Descartar
          </button>
        </div>
        {undoTarget && !dirty && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleUndo()}
            className="min-h-11 w-full rounded-xl border border-[var(--border)] px-4 py-2 text-sm text-[var(--text-secondary)] disabled:opacity-40"
          >
            Desfazer última aplicação
          </button>
        )}
      </section>
    </div>
  );
}
