"use client";

/**
 * Avatar flutuante do agente no topo centro do chat (referências do
 * Jadiel, 2026-12-15): avatar selecionado grande sobrepondo a conversa,
 * pílula abaixo com o nome que o usuário deu ao agente + atividade real
 * com ícone. Identidade Plutão (noite índigo + âmbar), sem marca copiada.
 *
 * Comportamento (decisão declarada):
 * - Atividade real (pensando, ferramenta nomeada, aprovação, Live,
 *   navegador): tamanho cheio.
 * - Ocioso: minimiza com elegância (avatar pequeno + só o nome) para
 *   nunca cobrir a conversa de forma permanente.
 * - Rolando para reler ou digitando: minimiza mesmo ativo, mantendo o
 *   rótulo curto — quem manda é a leitura/escrita do usuário.
 * - Nunca intercepta toque/clique (pointer-events-none): é presença,
 *   não controle. Animação por estado já vem do PersonaAvatar;
 *   prefers-reduced-motion desliga transições e animações no CSS.
 */
import { useEffect, useRef, useState } from "react";
import { PersonaAvatar } from "@/components/personalization/PersonaAvatar";
import { BotAvatar } from "@/components/bots/BotAvatar";
import type { PersonaAvatarId } from "@/lib/preferences/personalization";
import {
  resolvePresenceIdentity,
  type FloatingPresence,
  type PresenceIdentity,
  type PresenceKind,
} from "@/lib/chat/floatingPresence";

type Props = {
  agentName: string;
  agentAvatar: PersonaAvatarId;
  /** Bot que conduz a conversa (null = agente principal). */
  bot?: { name: string; avatar: string | null } | null;
  presence: FloatingPresence;
  /** Minimizar por contexto (rolando para reler / digitando). */
  compact?: boolean;
  /** Deslocamento do topo (ex.: abaixo do cabeçalho da conversa). */
  topClassName?: string;
};

function PresenceIcon({ kind }: { kind: PresenceKind }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    className: "shrink-0",
  };
  switch (kind) {
    case "browser":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
        </svg>
      );
    case "tool":
      return (
        <svg {...common}>
          <path d="M14.7 6.3a4.5 4.5 0 0 0-6 6L3 18l3 3 5.7-5.7a4.5 4.5 0 0 0 6-6L14 13l-3-3 3.7-3.7z" />
        </svg>
      );
    case "approval":
      return (
        <svg {...common}>
          <path d="M12 9v4M12 17h.01" />
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
        </svg>
      );
    case "listening":
    case "speaking":
    case "muted":
      return (
        <svg {...common}>
          <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
        </svg>
      );
    case "thinking":
    case "connecting":
      return (
        <svg {...common} className="shrink-0 motion-safe:animate-spin [animation-duration:2.4s]">
          <path d="M21 12a9 9 0 1 1-2.6-6.4" />
          <path d="M21 3v6h-6" />
        </svg>
      );
    default:
      return null;
  }
}

/** Graça para fallback genérico substituir nome específico (ms). */
const IDENTITY_GRACE_MS = 1600;

export function FloatingAgentPresence({ agentName, agentAvatar, bot, presence, compact = false }: Props) {
  const minimized = compact || !presence.active;
  const incoming: PresenceIdentity = typeof bot?.name === "string" && bot.name.trim()
    ? { name: bot.name.trim(), isBot: true }
    : { name: agentName, isBot: false };
  // Identidade estável: poll que perde o bot por um instante não
  // alterna Bot Loja/Pluto no cabeçalho; troca intencional sustentada
  // (genérico por mais que a graça) ou nome específico novo vencem.
  const [shown, setShown] = useState<PresenceIdentity & { avatar: string | null }>({
    ...incoming,
    avatar: bot?.avatar ?? null,
  });
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const incomingKey = `${incoming.isBot ? "bot" : "agent"}:${incoming.name}`;
  useEffect(() => {
    const resolved = resolvePresenceIdentity(shownRef.current, incoming);
    if (resolved === shownRef.current) {
      if (resolved.name === incoming.name && resolved.isBot === incoming.isBot) return;
      const timer = window.setTimeout(() => {
        setShown({
          ...resolvePresenceIdentity(shownRef.current, incoming, true),
          avatar: bot?.avatar ?? null,
        });
      }, IDENTITY_GRACE_MS);
      return () => window.clearTimeout(timer);
    }
    setShown({ ...resolved, avatar: bot?.avatar ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingKey]);
  const displayName = shown.name;
  const showBotAvatar = shown.isBot;
  const label = presence.label
    ? presence.detail
      ? `${presence.label} · ${presence.detail}`
      : presence.label
    : null;

  return (
    <div
      className="plutao-presence pointer-events-none relative z-10 mx-auto flex shrink-0 flex-col items-center"
      data-minimized={minimized ? "true" : "false"}
      data-kind={presence.kind}
    >
      <div className="plutao-presence__avatar">
        <div className="plutao-presence__avatar-scale">
          {showBotAvatar ? (
            <BotAvatar name={displayName} avatar={shown.avatar} size={48} />
          ) : (
            <PersonaAvatar
              avatar={agentAvatar}
              size={48}
              state={presence.avatarState}
              fallbackLabel={agentName}
            />
          )}
        </div>
      </div>
      {presence.active && !minimized && ["thinking","tool","browser","connecting"].includes(presence.kind) ? (
        <svg data-testid="orbital-computer" width="76" height="30" viewBox="0 0 76 30" aria-hidden className="-mt-2">
          <rect x="8" y="3" width="26" height="17" rx="3" fill="var(--surface-elevated)" stroke="var(--selo)" />
          <rect x="42" y="3" width="26" height="17" rx="3" fill="var(--surface-elevated)" stroke="var(--nucleo)" />
          <path d="M12 8h14M12 12h10M46 8h14M46 12h10" stroke="var(--text-muted)" strokeWidth="1.6" strokeLinecap="round"/>
          <path d="M4 26c12-5 56-5 68 0" fill="none" stroke="var(--selo)" strokeWidth="2.4" strokeLinecap="round"/>
          <rect x="29" y="22" width="18" height="4" rx="2" fill="var(--surface-elevated)" stroke="var(--border-strong)"/>
        </svg>
      ) : null}
      <div
        className="plutao-presence__pill mt-0.5 flex min-h-9 max-w-[min(80vw,22rem)] flex-col items-center bg-transparent px-2 py-0 text-center"
        role="status"
        aria-live="polite"
        aria-label={label ? `${displayName}: ${label}` : displayName}
      >
        <span className="max-w-full truncate text-sm font-semibold leading-tight text-[var(--text-primary)]">
          {displayName}
        </span>
        {label ? (
          <span
            className={`flex max-w-full items-center gap-1.5 text-xs leading-tight ${
              presence.kind === "approval"
                ? "font-medium text-[var(--selo)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            <PresenceIcon kind={presence.kind} />
            <span className="truncate">{label}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
}
