"use client";

import { useEffect, useRef, useState } from "react";
import { UserAvatar } from "@/components/UserAvatar";
import { userDisplayName } from "@/lib/auth/identity";

type Props = {
  userEmail: string;
  userName?: string | null;
  avatarUrl?: string | null;
  onIdentityChange?: (next: { name: string | null; avatarUrl: string | null }) => void;
  onNotify?: (msg: string, type: "success" | "info" | "warning" | "error") => void;
  agentName: string;
  agentIdentity: string;
  agentPersonality: string;
  setAgentName: (v: string) => void;
  setAgentIdentity: (v: string) => void;
  setAgentPersonality: (v: string) => void;
};

export function SettingsProfileSection({
  userEmail,
  userName,
  avatarUrl,
  onIdentityChange,
  onNotify,
  agentName,
  agentIdentity,
  agentPersonality,
  setAgentName,
  setAgentIdentity,
  setAgentPersonality,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  // Identidade pode vir da página (Configurações) ou ser buscada aqui
  // (Personalização) — a fonte é sempre /api/auth/me.
  const [ownName, setOwnName] = useState<string | null>(userName ?? null);
  const [ownAvatarUrl, setOwnAvatarUrl] = useState<string | null>(avatarUrl ?? null);
  const [nameDraft, setNameDraft] = useState(userName ?? "");
  const [busy, setBusy] = useState(false);
  const effectiveName = userName !== undefined ? userName : ownName;
  const effectiveAvatarUrl = avatarUrl !== undefined ? avatarUrl : ownAvatarUrl;
  const identity = { name: effectiveName, email: userEmail, avatarUrl: effectiveAvatarUrl };
  const notify = onNotify ?? (() => undefined);
  const applyIdentity = (next: { name: string | null; avatarUrl: string | null }) => {
    setOwnName(next.name);
    setOwnAvatarUrl(next.avatarUrl);
    onIdentityChange?.(next);
  };

  useEffect(() => {
    if (userName !== undefined && avatarUrl !== undefined) return;
    let cancelled = false;
    void fetch("/api/auth/me", { cache: "no-store" })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.user) return;
        setOwnName(data.user.name ?? null);
        setOwnAvatarUrl(data.user.avatarUrl ?? null);
        setNameDraft((prev) => prev || (data.user.name ?? ""));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveName() {
    const name = nameDraft.trim();
    if (!name || name === (effectiveName ?? "")) return;
    setBusy(true);
    try {
      const res = await fetch("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Não foi possível salvar o nome.");
      applyIdentity({ name: data.user?.name ?? name, avatarUrl: effectiveAvatarUrl });
      notify("Nome salvo. Ele aparece em todo o sistema.", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Não foi possível salvar o nome.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function uploadPhoto(file: File) {
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/auth/profile/avatar", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Não foi possível salvar a foto.");
      applyIdentity({ name: effectiveName, avatarUrl: data.avatarUrl ?? null });
      notify("Foto de perfil salva.", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Não foi possível salvar a foto.", "error");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function removePhoto() {
    setBusy(true);
    try {
      const res = await fetch("/api/auth/profile/avatar", { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Não foi possível remover a foto.");
      applyIdentity({ name: effectiveName, avatarUrl: null });
      notify("Foto removida. A letra inicial volta como fallback.", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Não foi possível remover a foto.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-6 animate-in fade-in duration-200">
      <div className="pb-3 border-b border-[var(--border)]">
        <h2 className="text-base font-semibold">Seu perfil</h2>
        <p className="text-xs text-[var(--text-muted)] mt-1">
          Foto e nome que aparecem no topo, no menu e no chat — a mesma identidade em todo o sistema.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <UserAvatar identity={identity} size={72} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="truncate text-base font-semibold text-[var(--text-primary)]">
            {userDisplayName(identity)}
          </p>
          <p className="truncate text-xs text-[var(--text-muted)]">{userEmail}</p>
          <p className="text-xs text-[var(--text-muted)]">
            {effectiveAvatarUrl
              ? "Foto reconhecida da sua conta ou enviada por você. Trocar aqui vale para todo o sistema."
              : "Sem foto ainda: entrar com Google reconhece a foto da conta, ou envie uma imagem."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            aria-label="Enviar foto de perfil"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void uploadPhoto(file);
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            className="min-h-11 rounded-xl bg-[var(--selo)] px-4 text-sm font-semibold text-[var(--base)] disabled:opacity-50 cursor-pointer"
          >
            {effectiveAvatarUrl ? "Trocar foto" : "Enviar foto"}
          </button>
          {effectiveAvatarUrl ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void removePhoto()}
              className="min-h-11 rounded-xl border border-[var(--border)] px-4 text-sm text-[var(--text-secondary)] disabled:opacity-50 cursor-pointer"
            >
              Remover
            </button>
          ) : null}
        </div>
      </div>
      <p className="-mt-3 text-[11px] text-[var(--text-muted)]">PNG, JPEG ou WebP, até 2 MB.</p>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor="profile-name" className="text-xs uppercase tracking-wider text-[var(--text-muted)]">
            Seu nome
          </label>
          <div className="flex gap-2">
            <input
              id="profile-name"
              type="text"
              value={nameDraft}
              maxLength={80}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder={userDisplayName(identity)}
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3.5 py-2.5 text-base outline-none focus:border-[var(--selo)]"
            />
            <button
              type="button"
              disabled={busy || !nameDraft.trim() || nameDraft.trim() === (effectiveName ?? "")}
              onClick={() => void saveName()}
              className="min-h-11 shrink-0 rounded-xl border border-[var(--border)] px-4 text-sm font-medium disabled:opacity-50 cursor-pointer"
            >
              Salvar nome
            </button>
          </div>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs uppercase tracking-wider text-[var(--text-muted)]">E-mail</label>
          <input
            type="email"
            value={userEmail}
            disabled
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] min-h-11 px-3.5 py-2.5 text-base text-[var(--text-muted)]"
          />
        </div>
      </div>

      <div className="border-t border-[var(--border)] pt-5">
        <h3 className="text-sm font-semibold">Agente</h3>
        <p className="mt-1 text-xs text-[var(--text-muted)]">Identidade do assistente Plutão</p>
      </div>

      <div className="space-y-1.5">
        <label className="text-xs uppercase tracking-wider text-[var(--text-muted)]">Nome do agente</label>
        <input
          type="text"
          value={agentName}
          onChange={(e) => setAgentName(e.target.value)}
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] min-h-11 px-3.5 py-2.5 text-base outline-none focus:border-[var(--selo)]"
        />
      </div>

      <div className="space-y-1.5">
        <label className="text-xs uppercase tracking-wider text-[var(--text-muted)]">Identidade</label>
        <input
          type="text"
          value={agentIdentity}
          onChange={(e) => setAgentIdentity(e.target.value)}
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] min-h-11 px-3.5 py-2.5 text-base outline-none focus:border-[var(--selo)]"
        />
      </div>

      <div className="space-y-1.5">
        <label className="text-xs uppercase tracking-wider text-[var(--text-muted)]">Personalidade</label>
        <textarea
          value={agentPersonality}
          onChange={(e) => setAgentPersonality(e.target.value)}
          rows={3}
          className="w-full rounded-xl border border-[var(--border)] bg-[var(--base)] min-h-11 px-3.5 py-2.5 text-base outline-none focus:border-[var(--selo)] resize-none"
        />
      </div>
    </section>
  );
}
