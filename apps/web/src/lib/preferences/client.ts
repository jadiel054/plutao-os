"use client";

/**
 * Cliente HTTP das preferências de personalização. Usado só no browser:
 * fala com `/api/user/preferences` (validação canônica no servidor).
 */
import type { AgentPersona, ChatPreferences, AppearancePreferences } from "./personalization";

export type StoredPreferences = {
  appearance?: AppearancePreferences;
  personas?: AgentPersona[];
  activePersonaId?: string | null;
  chat?: ChatPreferences;
  [key: string]: unknown;
};

export type PatchResult =
  | { ok: true; preferences: StoredPreferences }
  | { ok: false; error: string };

export async function fetchPreferences(): Promise<StoredPreferences | null> {
  try {
    const res = await fetch("/api/user/preferences", { cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { preferences?: StoredPreferences };
    return data.preferences ?? {};
  } catch {
    return null;
  }
}

export async function patchPreferences(patch: Record<string, unknown>): Promise<PatchResult> {
  try {
    const res = await fetch("/api/user/preferences", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = (await res.json().catch(() => ({}))) as {
      preferences?: StoredPreferences;
      error?: string;
    };
    if (!res.ok) {
      return { ok: false, error: data.error ?? "Não foi possível salvar as preferências" };
    }
    return { ok: true, preferences: data.preferences ?? {} };
  } catch {
    return { ok: false, error: "Erro de rede ao salvar preferências" };
  }
}
