"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useModelMode, getStatusColor } from "@/hooks/useModelMode";
import { UserMenu } from "@/components/UserMenu";
import { ModeControlModal, MODE_CONTROL_EVENT } from "@/components/ModeControlModal";
import { ViewModeToggle } from "@/components/ViewModeToggle";
import { BrandMark } from "@/components/BrandMark";
import { GuestChatMigrate } from "@/components/GuestChatMigrate";
import { DesktopNav } from "@/components/DesktopNav";
import { GLOBAL_SEARCH_EVENT } from "@/components/GlobalSearch";
import {
  USER_IDENTITY_EVENT,
  cacheUserIdentity,
  readCachedUserIdentity,
  type CachedUserIdentity,
  type UserIdentityChange,
} from "@/lib/auth/identity";

export interface HeaderProps {
  userEmail?: string;
  onNotify?: (message: string, type: "success" | "info" | "warning" | "error") => void;
  /** Layout enxuto do chat: menu lateral + nova conversa */
  variant?: "default" | "chat";
  onOpenMenu?: () => void;
  onNewChat?: () => void;
  /** Ações do topo do chat (seletor de modelo), ao lado do balão. */
  chatTopActions?: ReactNode;
}

export function Header({ userEmail, onNotify, variant = "default", onOpenMenu, onNewChat, chatTopActions }: HeaderProps) {
  const pathname = usePathname();
  const { mode, isOnline } = useModelMode();
  const [isModeModalOpen, setIsModeModalOpen] = useState(false);
  // Identidade real (nome/foto) de uma fonte só: /api/auth/me. A prop
  // userEmail das páginas continua valendo como e-mail quando informada.
  // Semeia com a última identidade conhecida: remontar/navegar não
  // alterna Jadiel/Conta Plutão até o /api/auth/me responder.
  const [identity, setIdentity] = useState<CachedUserIdentity | null>(() =>
    readCachedUserIdentity()
  );
  useEffect(() => {
    let cancelled = false;
    const cached = readCachedUserIdentity();
    if (cached) setIdentity((prev) => prev ?? cached);
    void fetch("/api/auth/me", { cache: "no-store" })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.user) return;
        const next: CachedUserIdentity = {
          name: data.user.name ?? null,
          email: data.user.email ?? "",
          avatarUrl: data.user.avatarUrl ?? null,
        };
        cacheUserIdentity(next);
        setIdentity(next);
      })
      .catch(() => undefined);
    // Foto/nome trocados no perfil atualizam o topo na hora.
    const onIdentity = (event: Event) => {
      const detail = (event as CustomEvent<UserIdentityChange>).detail;
      if (!detail) return;
      setIdentity((prev) => {
        const next = prev
          ? { ...prev, name: detail.name, avatarUrl: detail.avatarUrl }
          : { name: detail.name, email: userEmail ?? "", avatarUrl: detail.avatarUrl };
        cacheUserIdentity(next);
        return next;
      });
    };
    window.addEventListener(USER_IDENTITY_EVENT, onIdentity);
    return () => {
      cancelled = true;
      window.removeEventListener(USER_IDENTITY_EVENT, onIdentity);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const isChat = variant === "chat" || pathname === "/chat";
  // Topo limpo vale também no /navegador: sem pílula AUTO e sem menu do
  // usuário lá — logo/navegação ficam (não é o chat).
  const cleanTop = isChat || pathname === "/navegador";

  // Modo de IA saiu do topo do chat (menu "J" + pílula AUTO): quem
  // abre agora é o rodapé do menu hambúrguer, via evento.
  useEffect(() => {
    const onOpenMode = () => setIsModeModalOpen(true);
    window.addEventListener(MODE_CONTROL_EVENT, onOpenMode);
    return () => window.removeEventListener(MODE_CONTROL_EVENT, onOpenMode);
  }, []);

  const statusColor = getStatusColor(mode, isOnline);

  return (
    <>
      <GuestChatMigrate email={userEmail} />
      <header className="border-b border-[var(--border)] bg-[var(--surface)]/90 backdrop-blur-md sticky top-0 z-40">
        <div className={`mx-auto max-w-5xl px-3 ${isChat ? "h-11" : "h-14"} flex items-center justify-between gap-2`}>
          <div className="flex items-center gap-1 min-w-0">
            {isChat ? (
              <>
                <button
                  type="button"
                  onClick={onOpenMenu}
                  className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--base)] hover:text-[var(--text-primary)]"
                  aria-label="Abrir menu e histórico"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                    <path d="M4 7h16M4 12h16M4 17h10" strokeLinecap="round" />
                  </svg>
                </button>
              </>
            ) : null}
            {/* Chat limpo: sem logo ocupando tela — só o essencial
                (menu, nova conversa, busca, perfil). Logo fica nas
                demais telas e dentro do menu. */}
            {!isChat ? (
              <Link href="/" className="flex items-center gap-2 group min-w-0">
                <BrandMark size={28} />
                <div className="hidden sm:flex flex-col">
                  <span className="font-semibold text-sm tracking-tight text-[var(--text-primary)]">
                    Plut<span className="text-[var(--selo)]">ão</span>
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)] leading-none">
                    Missões · Evidência
                  </span>
                </div>
              </Link>
            ) : null}

            {!isChat ? <DesktopNav /> : null}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {isChat ? chatTopActions : null}
            {onNewChat ? (
              <button
                type="button"
                onClick={onNewChat}
                className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--base)] hover:text-[var(--selo)]"
                aria-label="Nova conversa"
                title="Nova conversa"
              >
                {/* Balão de conversa com + dentro (não é "+" solto). */}
                <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                  <path d="M12 8v7M8.5 11.5h7" />
                </svg>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event(GLOBAL_SEARCH_EVENT))}
              className="hidden min-h-11 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--base)]/50 px-3 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--selo)]/40 hover:text-[var(--text-primary)] md:flex"
              aria-label="Buscar missão, bot, conversa ou página"
              title="Buscar (Ctrl+K)"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" strokeLinecap="round" />
              </svg>
              Buscar
              <kbd className="rounded border border-[var(--border)] px-1 font-mono text-[10px]">Ctrl K</kbd>
            </button>
            {/* Topo do chat limpo (2026-12-16): sem pílula AUTO e sem
                menu do usuário ("J") — Modo de IA, configurações e
                sair moram no menu hambúrguer. Fora do chat, ficam. */}
            {!cleanTop ? (
            <button
              type="button"
              onClick={() => setIsModeModalOpen(true)}
              className={`
                flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border
                border-[var(--border)] bg-[var(--base)]/50 text-[var(--text-primary)]
                hover:border-[var(--selo)]/40 active:scale-95 transition-all cursor-pointer
              `}
              title="Modo de operação (Online / Híbrido / Offline)"
            >
              <span className={`w-1.5 h-1.5 rounded-full ${statusColor}`} />
              <span className="font-mono text-[10px] tracking-tight uppercase opacity-90">
                {mode === "auto" ? "Auto" : mode === "online" ? "Online" : "Offline"}
              </span>
            </button>

            ) : null}

            {!cleanTop ? <ViewModeToggle /> : null}

            {!cleanTop ? (
              <UserMenu
                userEmail={userEmail || identity?.email}
                userName={identity?.name}
                avatarUrl={identity?.avatarUrl}
                onOpenModeModal={() => setIsModeModalOpen(true)}
              />
            ) : null}
          </div>
        </div>
      </header>

      <ModeControlModal
        isOpen={isModeModalOpen}
        onClose={() => setIsModeModalOpen(false)}
        onNotify={onNotify}
      />
    </>
  );
}
