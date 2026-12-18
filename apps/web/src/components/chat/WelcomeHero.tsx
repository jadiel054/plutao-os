"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { PersonaAvatarId } from "@/lib/preferences/personalization";
import {
  buildQuickActions,
  type ContinuityTarget,
  greetingFor,
  type QuickAction,
  type QuickActionKind,
  type WelcomeContext,
} from "@/lib/chat/nixWelcome";

type WelcomeHeroProps = {
  agentName: string;
  agentAvatar?: PersonaAvatarId;
  agentIdentity: string;
  context: WelcomeContext;
  localMode?: boolean;
  onSelectAction: (action: QuickAction) => void;
  onResume?: (target: ContinuityTarget) => void;
};

const KIND_ICONS: Record<QuickActionKind, ReactNode> = {
  mission: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4" />
      <line x1="12" y1="2" x2="12" y2="5" />
    </svg>
  ),
  conversation: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" />
    </svg>
  ),
  project: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  ),
  tasks: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d="M8 12.5l2.5 2.5L16 9.5" />
    </svg>
  ),
  files: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M3 12h18" />
    </svg>
  ),
  data: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M22 20H2" />
    </svg>
  ),
  what: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 3l1.9 4.6L18.5 9l-4.6 1.4L12 15l-1.9-4.6L5.5 9l4.6-1.4z" />
      <path d="M19 15l.8 2 2 .8-2 .8L19 20.6l-.8-2-2-.8 2-.8z" />
    </svg>
  ),
  overview: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </svg>
  ),
};

/**
 * Tela inicial do chat: hierarquia clara (avatar/greeting, continuidade,
 * ações rápidas) com a caixa de mensagem como foco principal logo abaixo.
 * Cards sem bordas visíveis, superfícies discretas, responsivo.
 */
export function WelcomeHero({ agentName, context, onSelectAction }: WelcomeHeroProps) {
  // Saudação calculada no cliente (horário local) após a montagem para
  // evitar divergência de hidratação.
  const [greeting, setGreeting] = useState("O que vamos construir hoje?");
  useEffect(() => {
    setGreeting(greetingFor(new Date().getHours(), agentName).replace(/ Eu sou .*\.$/, "") + " O que vamos construir hoje?");
  }, [agentName]);

  const actions: QuickAction[] = buildQuickActions(context);

  return (
    <div className="relative flex min-h-full flex-col items-center justify-center overflow-hidden px-2 py-6 text-center sm:py-14">
      {/* Clima noite índigo + âmbar (tokens da paleta, sem cor fixa) */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(60% 50% at 50% 0%, color-mix(in srgb, var(--selo) 16%, transparent) 0%, transparent 70%), radial-gradient(80% 60% at 50% 110%, color-mix(in srgb, var(--nucleo) 22%, transparent) 0%, transparent 70%)",
        }}
      />
      <h2 className="relative max-w-md text-xl font-semibold leading-snug text-[var(--text-primary)] sm:text-3xl">
        {greeting}
      </h2>



      {actions.length > 0 ? (
        <div className="relative mt-8 grid w-full max-w-xl grid-cols-1 gap-2.5 min-[420px]:grid-cols-2" aria-label="Ações rápidas">
          {actions.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onSelectAction(a)}
              className="group flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border border-transparent bg-transparent px-4 py-3.5 text-left backdrop-blur-sm transition-colors hover:bg-[var(--surface-elevated)]/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--selo)]/50"
            >
              <span className="mt-0.5 shrink-0 text-[var(--selo)] transition-transform group-hover:scale-110" aria-hidden>
                {KIND_ICONS[a.kind]}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium text-[var(--text-primary)]">{a.label}</span>
                <span className="block truncate text-[11px] text-[var(--text-muted)]">{a.description}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
