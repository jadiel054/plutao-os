"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, FolderKanban, ListChecks, MessageSquareText, Radar, Timer } from "lucide-react";
import { NixAvatar } from "./nix/NixAvatar";
import {
  buildQuickActions,
  continuityLine,
  greetingFor,
  type QuickAction,
  type QuickActionKind,
  type WelcomeContext,
} from "@/lib/chat/nixWelcome";

type WelcomeHeroProps = {
  agentName: string;
  agentIdentity: string;
  context: WelcomeContext;
  localMode?: boolean;
  onSelectAction: (action: QuickAction) => void;
};

const KIND_ICONS: Record<QuickActionKind, typeof Radar> = {
  mission: Radar,
  conversation: MessageSquareText,
  project: FolderKanban,
  tasks: ListChecks,
  overview: Timer,
};

/**
 * Tela inicial do chat: hierarquia clara (avatar/greeting, continuidade,
 * ações rápidas) com a caixa de mensagem como foco principal logo abaixo.
 */
export function WelcomeHero({ agentName, agentIdentity, context, localMode = false, onSelectAction }: WelcomeHeroProps) {
  // Saudação calculada no cliente (horário local) após a montagem para
  // evitar divergência de hidratação.
  const [greeting, setGreeting] = useState("Olá. Eu sou " + agentName + ".");
  useEffect(() => {
    setGreeting(greetingFor(new Date().getHours(), agentName));
  }, [agentName]);

  const actions: QuickAction[] = buildQuickActions(context);
  const continuity = continuityLine(context);

  return (
    <div className="flex min-h-full flex-col items-center justify-center px-1 py-8 text-center sm:py-12">
      <p className="eyebrow flex items-center gap-2">
        <span className="status-dot bg-emerald-400" />
        {agentName} · agente principal
      </p>

      <div className="relative mt-5 flex items-center justify-center">
        <div
          className="nix-hero-glow absolute inset-0 rounded-full blur-2xl"
          aria-hidden
          style={{ background: "radial-gradient(circle, rgba(79,240,212,0.30) 0%, transparent 70%)" }}
        />
        <span className="relative flex h-[72px] w-[72px] items-center justify-center rounded-[1.4rem] border border-[var(--v2-line-strong)] bg-white/[0.03] shadow-[0_18px_60px_rgba(0,0,0,0.35)]">
          <NixAvatar size={56} className="relative" />
        </span>
      </div>

      <h2 className="headline mt-5 max-w-lg text-[clamp(1.5rem,4.4vw,2.1rem)]">{greeting}</h2>

      {continuity ? (
        <p className="mt-2 inline-flex items-center gap-2 rounded-full border border-[var(--selo)]/25 bg-[var(--selo)]/[0.07] px-3 py-1 text-[11.5px] text-[var(--selo)]">
          <Radar size={12} />
          {continuity}
        </p>
      ) : null}

      <p className="mt-3 max-w-md text-[12.5px] leading-5 text-[var(--v2-text-2)]">{agentIdentity}</p>
      <p className="mt-1 max-w-md text-[11px] leading-5 text-[var(--v2-text-3)]">
        {localMode
          ? "Modo Local Ativo: as respostas serão geradas diretamente no seu dispositivo."
          : "Conversa livre ou projeto: descubro a intenção, alinho o caminho e só então executo."}
      </p>

      {actions.length > 0 ? (
        <div className="mt-7 grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2" aria-label="Ações rápidas">
          {actions.map((a) => {
            const Icon = KIND_ICONS[a.kind];
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => onSelectAction(a)}
                className="group flex cursor-pointer items-start gap-3 rounded-2xl border border-[var(--v2-line)] bg-white/[0.02] px-3.5 py-3 text-left transition-all hover:border-[var(--v2-line-strong)] hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--selo)]/50"
              >
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--v2-line)] bg-white/[0.03] text-[var(--selo)] transition-transform group-hover:scale-105">
                  <Icon size={15} strokeWidth={1.8} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-[var(--v2-text)]">{a.label}</span>
                    <ArrowUpRight size={13} className="shrink-0 text-[var(--v2-text-3)] transition-all group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-[var(--selo)]" />
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-[var(--v2-text-3)]">{a.description}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <p className="mt-6 font-mono text-[9.5px] uppercase tracking-[0.16em] text-[var(--v2-text-3)]">
        Plano → evidência → entrega · nada executa sem alinhamento
      </p>
    </div>
  );
}
