"use client";
/**
 * Seletor de bot do Chat.
 *
 * - "Nix" é o agente principal (botId null) — comportamento histórico.
 * - Bots personalizados vêm de /api/bots (só os do usuário).
 * - Ao trocar de bot com uma conversa aberta, o Chat abre uma conversa nova:
 *   o bot é persistido por conversa e não se mistura no meio de um histórico.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BotAvatar } from "@/components/bots/BotAvatar";
import { PersonaAvatar } from "@/components/personalization/PersonaAvatar";
import { useAgentAvatar } from "@/lib/preferences/useAgentAvatar";

export type BotOption = {
  id: string;
  name: string;
  avatar: string | null;
  description?: string | null;
};

type Props = {
  bots: BotOption[];
  selectedBotId: string | null;
  onSelect: (botId: string | null) => void;
  /** Quando a conversa atual já tem bot, trocar abre uma nova conversa. */
  conversationHasBot?: boolean;
};

export function BotSelector({ bots, selectedBotId, onSelect, conversationHasBot = false }: Props) {
  const agent = useAgentAvatar();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = bots.find((bot) => bot.id === selectedBotId) ?? null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [open]);

  const pick = (botId: string | null) => {
    setOpen(false);
    onSelect(botId);
  };

  return (
    <div ref={rootRef} className="relative z-20 mx-auto -mb-11 w-full max-w-4xl px-3 sm:px-4">
      {/* Botão discreto (2026-12-18, prova no aparelho pós-#329): quem
          apresenta o agente é a presença central — aqui nada de avatar
          nem nome duplicados no canto. Só um ícone que abre o menu de
          bots; avatar e nome aparecem dentro do menu, para escolher.
          Toque (app/APK e navegador mobile): alvo de 44px. Desktop:
          hover realça e o title nomeia o bot atual. */}
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls="chat-bot-options"
          aria-label={`Bot da conversa: ${selected ? selected.name : agent.name}. Trocar`}
          title={`Bot da conversa: ${selected ? selected.name : agent.name} — trocar`}
          className="group flex h-11 items-center gap-0.5 rounded-full px-2 text-[var(--text-muted)] transition hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="4" y="8" width="16" height="12" rx="3" />
            <path d="M12 8V4" />
            <circle cx="12" cy="3" r="1" fill="currentColor" stroke="none" />
            <circle cx="9" cy="14" r="1" fill="currentColor" stroke="none" />
            <circle cx="15" cy="14" r="1" fill="currentColor" stroke="none" />
          </svg>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d={open ? "m6 15 6-6 6 6" : "m6 9 6 6-6-6"} />
          </svg>
        </button>
      </div>

      {open && (
        <div
          id="chat-bot-options"
          role="listbox"
          aria-label="Escolher bot"
          className="absolute left-4 right-4 z-30 mt-1 space-y-1 rounded-xl border border-[var(--border)] bg-[var(--base)]/95 p-1.5 shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-top-1 duration-150 sm:right-auto sm:w-80"
        >
          {conversationHasBot ? (
            <p className="px-2.5 pb-1 pt-1.5 text-[11px] text-[var(--text-muted)]">
              Trocar de bot abre uma nova conversa.
            </p>
          ) : null}
          <button
            type="button"
            role="option"
            aria-selected={!selected}
            onClick={() => pick(null)}
            className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition hover:bg-[var(--surface)] ${
              !selected ? "bg-[var(--surface)]" : ""
            }`}
          >
            <PersonaAvatar avatar={agent.avatar} size={26} fallbackLabel={agent.name} />
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-[var(--text-primary)]">{agent.name}</span>
              <span className="block truncate text-[11px] text-[var(--text-muted)]">
                Agente principal — conversa livre com todas as capacidades da conta.
              </span>
            </span>
          </button>
          {bots.map((bot) => (
            <button
              key={bot.id}
              type="button"
              role="option"
              aria-selected={selected?.id === bot.id}
              onClick={() => pick(bot.id)}
              className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition hover:bg-[var(--surface)] ${
                selected?.id === bot.id ? "bg-[var(--surface)]" : ""
              }`}
            >
              <BotAvatar name={bot.name} avatar={bot.avatar} size={24} />
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold text-[var(--text-primary)]">{bot.name}</span>
                <span className="block truncate text-[11px] text-[var(--text-muted)]">
                  {bot.description || "Bot personalizado"}
                </span>
              </span>
            </button>
          ))}
          <div className="flex items-center justify-between border-t border-[var(--border)]/60 px-2.5 pt-1.5">
            <Link
              href="/bots"
              onClick={() => setOpen(false)}
              className="text-[11px] font-semibold text-[var(--selo)] hover:underline"
            >
              Gerenciar bots
            </Link>
            <Link
              href="/bots?novo=1"
              onClick={() => setOpen(false)}
              className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              + Criar bot
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
