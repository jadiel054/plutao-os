"use client";

/**
 * Avatar + nome efetivos do agente, globais: uma vez selecionado,
 * permanece em todas as superfícies (topo do chat, boas-vindas, orbe
 * do Live) até o usuário trocar — no seletor ou pedindo no chat.
 * A troca dispara `plutao:agent-avatar-changed` e todo mundo atualiza
 * sem recarregar.
 */
import { useEffect, useState } from "react";
import {
  DEFAULT_PERSONA_AVATAR,
  resolvePersonaAvatarId,
  type PersonaAvatarId,
} from "./personalization";

export const AGENT_AVATAR_EVENT = "plutao:agent-avatar-changed";

export type AgentAvatarSelection = {
  avatar: PersonaAvatarId;
  name: string;
  personaId: string | null;
};

const DEFAULT_SELECTION: AgentAvatarSelection = {
  avatar: DEFAULT_PERSONA_AVATAR,
  name: "Nix",
  personaId: null,
};

let cached: AgentAvatarSelection | null = null;

export function announceAgentAvatar(selection: Partial<AgentAvatarSelection>): void {
  cached = { ...(cached ?? DEFAULT_SELECTION), ...selection };
  window.dispatchEvent(new CustomEvent(AGENT_AVATAR_EVENT, { detail: cached }));
}

export function useAgentAvatar(): AgentAvatarSelection {
  const [selection, setSelection] = useState<AgentAvatarSelection>(cached ?? DEFAULT_SELECTION);

  useEffect(() => {
    let cancelled = false;
    if (!cached) {
      fetch("/api/agent", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled || !data?.effective) return;
          cached = {
            avatar: resolvePersonaAvatarId(data.effective.avatar) ?? DEFAULT_PERSONA_AVATAR,
            name: typeof data.effective.name === "string" && data.effective.name ? data.effective.name : "Nix",
            personaId: typeof data.effective.personaId === "string" ? data.effective.personaId : null,
          };
          setSelection(cached);
        })
        .catch(() => {
          /* convidado/sem sessão: fica o padrão, sem erro na tela */
        });
    }
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<AgentAvatarSelection>).detail;
      if (detail) setSelection(detail);
    };
    window.addEventListener(AGENT_AVATAR_EVENT, onChange);
    return () => {
      cancelled = true;
      window.removeEventListener(AGENT_AVATAR_EVENT, onChange);
    };
  }, []);

  return selection;
}
