"use client";

import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_CHAT_DISPLAY,
  PERSONALIZATION_LIMITS,
  type ChatDisplayPreferences,
} from "@/lib/preferences/personalization";
import { fetchPreferences, patchPreferences } from "@/lib/preferences/client";

type Props = {
  onNotify: (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;
};

const DISPLAY_OPTIONS: Array<{ key: keyof ChatDisplayPreferences; label: string; description: string }> = [
  { key: "showTimestamps", label: "Mostrar horário das mensagens", description: "Hora local em cada mensagem." },
  { key: "showSuggestions", label: "Mostrar sugestões iniciais", description: "Chips na tela vazia do Chat." },
  { key: "compactMessages", label: "Mensagens compactas", description: "Menos espaçamento entre bolhas." },
];

const SUGGESTION_SLOTS = PERSONALIZATION_LIMITS.maxChatSuggestions;

export function ChatPreferencesSection({ onNotify }: Props) {
  const [greeting, setGreeting] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>(Array(SUGGESTION_SLOTS).fill(""));
  const [display, setDisplay] = useState<ChatDisplayPreferences>(DEFAULT_CHAT_DISPLAY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const prefs = await fetchPreferences();
      const chat = prefs?.chat;
      if (chat) {
        setGreeting(chat.greeting ?? "");
        const list = Array.isArray(chat.suggestions) ? chat.suggestions.slice(0, SUGGESTION_SLOTS) : [];
        setSuggestions([...list, ...Array(SUGGESTION_SLOTS - list.length).fill("")]);
        setDisplay({ ...DEFAULT_CHAT_DISPLAY, ...(chat.display ?? {}) });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      const cleanSuggestions = suggestions
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, SUGGESTION_SLOTS);
      const res = await patchPreferences({
        chat: {
          greeting: greeting.trim() ? greeting.trim() : null,
          suggestions: cleanSuggestions,
          display,
        },
      });
      if (!res.ok) {
        onNotify(res.error, "error", "Chat");
        return;
      }
      const stored = res.preferences.chat;
      if (stored) {
        setGreeting(stored.greeting ?? "");
        const list = Array.isArray(stored.suggestions) ? stored.suggestions.slice(0, SUGGESTION_SLOTS) : [];
        setSuggestions([...list, ...Array(SUGGESTION_SLOTS - list.length).fill("")]);
        setDisplay({ ...DEFAULT_CHAT_DISPLAY, ...(stored.display ?? {}) });
      }
      onNotify("Preferências de Chat salvas", "success", "Chat");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6">
        <p className="text-xs font-mono text-[var(--text-muted)]">Carregando preferências de Chat…</p>
      </section>
    );
  }

  const previewGreeting = greeting.trim() || "Olá. Eu sou Nix.";
  const previewSuggestions = suggestions.map((s) => s.trim()).filter(Boolean);

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-6 space-y-5">
        <div className="border-b border-[var(--border)] pb-3">
          <h2 className="text-base font-semibold">Mensagem de abertura</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Salva na sua conta e exibida na prévia abaixo. A aplicação na tela inicial do Chat é integração
            pendente — esta área não simula o efeito. Máximo de {PERSONALIZATION_LIMITS.chatGreeting} caracteres.
          </p>
        </div>
        <label className="block space-y-1.5">
          <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Saudação</span>
          <textarea
            value={greeting}
            rows={2}
            maxLength={PERSONALIZATION_LIMITS.chatGreeting}
            onChange={(e) => setGreeting(e.target.value)}
            placeholder="Olá. Eu sou Nix."
            className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--selo)]"
          />
        </label>

        <div className="space-y-2">
          <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
            Sugestões iniciais (até {SUGGESTION_SLOTS})
          </p>
          {suggestions.map((value, index) => (
            <input
              key={index}
              type="text"
              value={value}
              maxLength={PERSONALIZATION_LIMITS.chatSuggestion}
              onChange={(e) => {
                const next = [...suggestions];
                next[index] = e.target.value;
                setSuggestions(next);
              }}
              placeholder={`Sugestão ${index + 1}`}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2 text-sm outline-none focus:border-[var(--selo)]"
            />
          ))}
        </div>

        <div className="space-y-2">
          <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Exibição</p>
          {DISPLAY_OPTIONS.map((option) => (
            <label
              key={option.key}
              className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--base)] px-4 py-3"
            >
              <span>
                <span className="block text-sm text-[var(--text-primary)]">{option.label}</span>
                <span className="mt-0.5 block text-[10px] text-[var(--text-muted)]">{option.description}</span>
              </span>
              <input
                type="checkbox"
                checked={display[option.key]}
                onChange={(e) => setDisplay({ ...display, [option.key]: e.target.checked })}
                className="h-4 w-4 accent-[var(--selo)]"
              />
            </label>
          ))}
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-50"
        >
          {saving ? "Salvando…" : "Salvar preferências de Chat"}
        </button>
      </section>

      <section className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--base)] p-4 sm:p-6" aria-live="polite">
        <p className="text-[10px] font-mono uppercase tracking-wider text-[var(--text-muted)]">
          Prévia (somente nesta tela)
        </p>
        <p className="text-lg font-semibold text-[var(--text-primary)]">{previewGreeting}</p>
        {display.showSuggestions && previewSuggestions.length > 0 ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {previewSuggestions.map((s) => (
              <span
                key={s}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-secondary)]"
              >
                {s}
              </span>
            ))}
          </div>
        ) : null}
        <p className="text-[10px] text-[var(--text-muted)]">
          {display.compactMessages ? "Bolhas compactas" : "Bolhas confortáveis"} ·{" "}
          {display.showTimestamps ? "com horário" : "sem horário"}
        </p>
      </section>
    </div>
  );
}
