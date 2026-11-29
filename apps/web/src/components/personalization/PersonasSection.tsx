"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PersonaAvatar } from "@/components/personalization/PersonaAvatar";
import {
  PERSONA_AVATARS,
  PERSONA_AVATAR_IDS,
  PERSONALIZATION_LIMITS,
  type AgentPersona,
  type PersonaAvatarId,
} from "@/lib/preferences/personalization";
import { fetchPreferences, patchPreferences } from "@/lib/preferences/client";

type Props = {
  onNotify: (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;
  /** Avisa a página para recarregar a identidade efetiva. */
  onChanged?: () => void;
};

type Draft = {
  id: string | null;
  name: string;
  identity: string;
  personality: string;
  avatar: PersonaAvatarId;
};

const EMPTY_DRAFT: Draft = { id: null, name: "", identity: "", personality: "", avatar: "nix" };

/**
 * Personas: lista limitada (12), CRUD local com PATCH atômico da lista e
 * `activePersonaId` sempre validado pelo servidor contra a lista final.
 */
export function PersonasSection({ onNotify, onChanged }: Props) {
  const [personas, setPersonas] = useState<AgentPersona[]>([]);
  const [activePersonaId, setActivePersonaId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const prefs = await fetchPreferences();
      if (!prefs) {
        onNotify("Não foi possível carregar as personas", "error");
        return;
      }
      setPersonas(Array.isArray(prefs.personas) ? prefs.personas : []);
      setActivePersonaId(typeof prefs.activePersonaId === "string" ? prefs.activePersonaId : null);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  const active = useMemo(
    () => personas.find((p) => p.id === activePersonaId) ?? null,
    [personas, activePersonaId]
  );

  const persist = useCallback(
    async (
      nextPersonas: AgentPersona[],
      nextActive: string | null,
      successMessage: string
    ): Promise<boolean> => {
      setSaving(true);
      try {
        const res = await patchPreferences({ personas: nextPersonas, activePersonaId: nextActive });
        if (!res.ok) {
          onNotify(res.error, "error", "Personas");
          return false;
        }
        const canonical = Array.isArray(res.preferences.personas) ? res.preferences.personas : [];
        setPersonas(canonical);
        setActivePersonaId(
          typeof res.preferences.activePersonaId === "string" ? res.preferences.activePersonaId : null
        );
        onNotify(successMessage, "success", "Personas");
        onChanged?.();
        return true;
      } finally {
        setSaving(false);
      }
    },
    [onNotify, onChanged]
  );

  const saveDraft = async () => {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      onNotify("Dê um nome à persona", "warning", "Personas");
      return;
    }
    const persona: AgentPersona = {
      id: draft.id ?? (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `p-${Date.now()}`),
      name,
      identity: draft.identity.trim(),
      personality: draft.personality.trim() || null,
      avatar: draft.avatar,
      createdAt: draft.id ? personas.find((p) => p.id === draft.id)?.createdAt ?? Date.now() : Date.now(),
    };
    const next = draft.id
      ? personas.map((p) => (p.id === draft.id ? persona : p))
      : [...personas, persona];
    const ok = await persist(next, activePersonaId, draft.id ? "Persona atualizada" : "Persona criada");
    if (ok) setDraft(null);
  };

  const activate = async (id: string | null) => {
    await persist(personas, id, id ? "Persona ativada" : "Persona desativada");
  };

  const remove = async (persona: AgentPersona) => {
    if (typeof window !== "undefined" && !window.confirm(`Excluir a persona “${persona.name}”?`)) return;
    const next = personas.filter((p) => p.id !== persona.id);
    const nextActive = activePersonaId === persona.id ? null : activePersonaId;
    await persist(next, nextActive, "Persona excluída");
  };

  if (loading) {
    return (
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <p className="text-xs font-mono text-[var(--text-muted)]">Carregando personas…</p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h2 className="text-base font-semibold">Personas</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              A persona ativa sobrepõe nome, identidade e personalidade no Chat. Campos vazios continuam
              vindo do perfil base. Até {PERSONALIZATION_LIMITS.maxPersonas} personas.
            </p>
          </div>
          <button
            type="button"
            disabled={saving || personas.length >= PERSONALIZATION_LIMITS.maxPersonas}
            onClick={() => setDraft({ ...EMPTY_DRAFT })}
            className="rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-40"
          >
            Nova persona
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--base)] px-4 py-3">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Em uso</p>
            <p className="truncate text-sm text-[var(--text-primary)]">{active ? active.name : "Perfil base"}</p>
          </div>
          {active ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void activate(null)}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)] disabled:opacity-40"
            >
              Voltar ao perfil base
            </button>
          ) : null}
        </div>

        {personas.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">
            Nenhuma persona ainda. Crie uma para alternar entre contextos (ex.: trabalho, pesquisa, código).
          </p>
        ) : (
          <ul className="space-y-2">
            {personas.map((persona) => {
              const isActive = persona.id === activePersonaId;
              return (
                <li
                  key={persona.id}
                  className={`flex flex-wrap items-start gap-3 rounded-xl border p-4 ${
                    isActive ? "border-[var(--selo)]/60 bg-[var(--selo)]/5" : "border-[var(--border)]"
                  }`}
                >
                  <PersonaAvatar avatar={persona.avatar} size={36} fallbackLabel={persona.name} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-[var(--text-primary)]">{persona.name}</p>
                      {isActive ? (
                        <span className="rounded-lg bg-[var(--selo)]/20 px-2 py-0.5 text-[10px] font-mono font-bold text-[var(--selo)]">
                          ATIVA
                        </span>
                      ) : null}
                    </div>
                    {persona.identity ? (
                      <p className="mt-1 text-xs text-[var(--text-secondary)]">{persona.identity}</p>
                    ) : null}
                    {persona.personality ? (
                      <p className="mt-1 line-clamp-2 whitespace-pre-line text-[11px] text-[var(--text-muted)]">
                        {persona.personality}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {!isActive ? (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void activate(persona.id)}
                        className="rounded-lg border border-[var(--selo)]/50 px-3 py-1.5 text-xs text-[var(--selo)] disabled:opacity-40"
                      >
                        Ativar
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        setDraft({
                          id: persona.id,
                          name: persona.name,
                          identity: persona.identity,
                          personality: persona.personality ?? "",
                          avatar: persona.avatar,
                        })
                      }
                      className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--text-secondary)] disabled:opacity-40"
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void remove(persona)}
                      className="rounded-lg border border-red-500/40 px-3 py-1.5 text-xs text-red-400 disabled:opacity-40"
                    >
                      Excluir
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {draft ? (
        <section className="space-y-4 rounded-2xl border border-[var(--selo)]/40 bg-[var(--surface)] p-6">
          <h3 className="text-sm font-semibold">{draft.id ? "Editar persona" : "Nova persona"}</h3>
          <label className="block space-y-1.5">
            <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Nome</span>
            <input
              type="text"
              value={draft.name}
              maxLength={PERSONALIZATION_LIMITS.personaName}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--selo)]"
              placeholder="Ex.: Pesquisadora"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Identidade</span>
            <input
              type="text"
              value={draft.identity}
              maxLength={PERSONALIZATION_LIMITS.personaIdentity}
              onChange={(e) => setDraft({ ...draft, identity: e.target.value })}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--selo)]"
              placeholder="Ex.: pesquisadora sênior focada em fontes primárias"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Personalidade</span>
            <textarea
              value={draft.personality}
              maxLength={PERSONALIZATION_LIMITS.personaPersonality}
              rows={4}
              onChange={(e) => setDraft({ ...draft, personality: e.target.value })}
              className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--selo)]"
              placeholder="Ex.: criteriosa, cita evidências e admite incerteza"
            />
          </label>
          <div className="space-y-1.5">
            <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Avatar</span>
            <div className="flex flex-wrap gap-2">
              {PERSONA_AVATAR_IDS.map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={draft.avatar === id}
                  onClick={() => setDraft({ ...draft, avatar: id })}
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                    draft.avatar === id
                      ? "border-[var(--selo)] bg-[var(--selo)]/10"
                      : "border-[var(--border)]"
                  }`}
                >
                  <PersonaAvatar avatar={id} size={20} />
                  {PERSONA_AVATARS[id].label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void saveDraft()}
              className="rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-50"
            >
              {saving ? "Salvando…" : draft.id ? "Salvar persona" : "Criar persona"}
            </button>
            <button
              type="button"
              onClick={() => setDraft(null)}
              className="rounded-xl border border-[var(--border)] px-4 py-2 text-xs text-[var(--text-muted)]"
            >
              Cancelar
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
