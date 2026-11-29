"use client";

import { useCallback, useEffect, useState } from "react";
import { SettingsProfileSection } from "@/components/SettingsProfileSection";
import { PersonaAvatar } from "@/components/personalization/PersonaAvatar";
import {
  PERSONA_AVATARS,
  PERSONA_AVATAR_IDS,
  PERSONALIZATION_LIMITS,
  isPersonaAvatar,
  type AgentPersona,
  type PersonaAvatarId,
} from "@/lib/preferences/personalization";
import { fetchPreferences, patchPreferences } from "@/lib/preferences/client";

type Props = {
  userEmail: string;
  onNotify: (message: string, type?: "success" | "info" | "warning" | "error", title?: string) => void;
};

type EffectiveIdentity = {
  name: string;
  identity: string;
  personality: string | null;
  personaId: string | null;
  avatar: PersonaAvatarId | null;
};

/**
 * Identidade do agente = perfil BASE (tabela `agents`, via /api/agent) +
 * persona ativa (preferências). A persona sobrepõe o que ela define; o que
 * ela não define continua vindo do perfil base.
 */
export function IdentityPersonalization({ userEmail, onNotify }: Props) {
  const [name, setName] = useState("Nix");
  const [identity, setIdentity] = useState("operador do Plutão OS, assistente pessoal do usuário");
  const [personality, setPersonality] = useState("");
  const [avatar, setAvatar] = useState<PersonaAvatarId>("nix");
  const [effective, setEffective] = useState<EffectiveIdentity | null>(null);
  const [personas, setPersonas] = useState<AgentPersona[]>([]);
  const [activePersonaId, setActivePersonaId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [agentRes, prefs] = await Promise.all([
        fetch("/api/agent", { cache: "no-store" }).catch(() => null),
        fetchPreferences(),
      ]);
      if (agentRes?.ok) {
        const data = (await agentRes.json()) as {
          agent?: { name?: string; identity?: string | null; personality?: string | null };
          effective?: EffectiveIdentity;
        };
        if (data.agent?.name) setName(data.agent.name);
        if (data.agent?.identity) setIdentity(data.agent.identity);
        setPersonality(data.agent?.personality ?? "");
        if (data.effective) setEffective(data.effective);
      }
      if (prefs) {
        if (isPersonaAvatar(prefs.agentAvatar)) setAvatar(prefs.agentAvatar);
        if (Array.isArray(prefs.personas)) setPersonas(prefs.personas);
        setActivePersonaId(typeof prefs.activePersonaId === "string" ? prefs.activePersonaId : null);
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
      const res = await fetch("/api/agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, identity, personality }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        onNotify(data.error ?? "Falha ao salvar identidade", "error", "Identidade");
        return;
      }
      const avatarRes = await patchPreferences({ agentAvatar: avatar });
      if (!avatarRes.ok) {
        onNotify(avatarRes.error, "error", "Identidade");
        return;
      }
      onNotify("Identidade salva", "success", "Identidade");
      await load();
    } catch {
      onNotify("Erro de rede ao salvar identidade", "error");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <p className="text-xs font-mono text-[var(--text-muted)]">Carregando identidade…</p>
      </section>
    );
  }

  const activePersona = personas.find((p) => p.id === activePersonaId) ?? null;
  const effectiveName = effective?.name ?? name;
  const effectiveIdentity = effective?.identity ?? identity;
  const effectiveAvatar = effective?.avatar ?? avatar;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
        <div className="border-b border-[var(--border)] pb-3">
          <h2 className="text-base font-semibold">Avatar do agente</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Apenas presets locais (sem URL externa). Com uma persona ativa, o avatar dela prevalece.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {PERSONA_AVATAR_IDS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={avatar === id}
              onClick={() => setAvatar(id)}
              className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                avatar === id
                  ? "border-[var(--selo)] bg-[var(--selo)]/10"
                  : "border-[var(--border)] hover:border-[var(--border-strong)]"
              }`}
            >
              <PersonaAvatar avatar={id} size={22} />
              {PERSONA_AVATARS[id].label}
            </button>
          ))}
        </div>
      </section>

      <SettingsProfileSection
        userEmail={userEmail}
        agentName={name}
        agentIdentity={identity}
        agentPersonality={personality}
        setAgentName={setName}
        setAgentIdentity={setIdentity}
        setAgentPersonality={setPersonality}
      />

      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-3">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h2 className="text-base font-semibold">Identidade efetiva</h2>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              É exatamente o que o Chat usa no contexto do modelo.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void save()}
            className="rounded-xl bg-[var(--selo)] px-4 py-2 text-xs font-semibold text-[var(--base)] disabled:opacity-50"
          >
            {saving ? "Salvando…" : "Salvar identidade"}
          </button>
        </div>
        <div className="flex items-start gap-3">
          <PersonaAvatar avatar={effectiveAvatar} size={44} fallbackLabel={effectiveName} />
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold text-[var(--text-primary)]">{effectiveName}</p>
            <p className="text-xs text-[var(--text-secondary)]">{effectiveIdentity}</p>
            {effective?.personality ? (
              <p className="whitespace-pre-line text-[11px] text-[var(--text-muted)]">{effective.personality}</p>
            ) : null}
            <p className="text-[10px] font-mono text-[var(--text-muted)]">
              {activePersona
                ? `persona ativa: ${activePersona.name}`
                : "sem persona ativa — usando o perfil base"}
            </p>
          </div>
        </div>
        <p className="text-[10px] text-[var(--text-muted)]">
          Limites por campo: nome {PERSONALIZATION_LIMITS.agentName}, identidade {PERSONALIZATION_LIMITS.agentIdentity},
          personalidade {PERSONALIZATION_LIMITS.agentPersonality} caracteres.
        </p>
      </section>
    </div>
  );
}
