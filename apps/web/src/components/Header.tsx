"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useModelMode, getStatusColor } from "@/hooks/useModelMode";
import { UserMenu } from "@/components/UserMenu";
import { ModeControlModal } from "@/components/ModeControlModal";
import { ViewModeToggle } from "@/components/ViewModeToggle";
import { BrandMark } from "@/components/BrandMark";
import { GuestChatMigrate } from "@/components/GuestChatMigrate";
import { DesktopNav } from "@/components/DesktopNav";
import { GLOBAL_SEARCH_EVENT } from "@/components/GlobalSearch";
import { USER_IDENTITY_EVENT, type UserIdentityChange } from "@/lib/auth/identity";

export interface HeaderProps {
  userEmail?: string;
  onNotify?: (message: string, type: "success" | "info" | "warning" | "error") => void;
  /** Layout enxuto do chat: menu lateral + nova conversa */
  variant?: "default" | "chat";
  onOpenMenu?: () => void;
  onNewChat?: () => void;
}

export function Header({ userEmail, onNotify, variant = "default", onOpenMenu, onNewChat }: HeaderProps) {
  const pathname = usePathname();
  const { mode, isOnline } = useModelMode();
  const [isModeModalOpen, setIsModeModalOpen] = useState(false);
  // Identidade real (nome/foto) de uma fonte só: /api/auth/me. A prop
  // userEmail das páginas continua valendo como e-mail quando informada.
  const [identity, setIdentity] = useState<{ name: string | null; email: string; avatarUrl: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/auth/me", { cache: "no-store" })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.user) return;
        setIdentity({
          name: data.user.name ?? null,
          email: data.user.email ?? "",
          avatarUrl: data.user.avatarUrl ?? null,
        });
      })
      .catch(() => undefined);
    // Foto/nome trocados no perfil atualizam o topo na hora.
    const onIdentity = (event: Event) => {
      const detail = (event as CustomEvent<UserIdentityChange>).detail;
      if (!detail) return;
      setIdentity((prev) =>
        prev
          ? { ...prev, name: detail.name, avatarUrl: detail.avatarUrl }
          : { name: detail.name, email: userEmail ?? "", avatarUrl: detail.avatarUrl }
      );
    };
    window.addEventListener(USER_IDENTITY_EVENT, onIdentity);
    return () => {
      cancelled = true;
      window.removeEventListener(USER_IDENTITY_EVENT, onIdentity);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const isChat = variant === "chat" || pathname === "/chat";

  const statusColor = getStatusColor(mode, isOnline);

  return (
    <>
      <GuestChatMigrate email={userEmail} />
      <header className="border-b border-[var(--border)] bg-[var(--surface)]/90 backdrop-blur-md sticky top-0 z-40">
        <div className="mx-auto max-w-5xl px-4 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            {isChat ? (
              <button
                type="button"
                onClick={onOpenMenu}
                className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--base)] hover:text-[var(--text-primary)] transition-colors"
                aria-label="Abrir menu e histórico"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <path d="M4 7h16M4 12h16M4 17h10" strokeLinecap="round" />
                </svg>
              </button>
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
            {isChat && onNewChat ? (
              <button
                type="button"
                onClick={onNewChat}
                className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--base)] hover:text-[var(--selo)] transition-colors"
                aria-label="Nova conversa"
                title="Nova conversa"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <path d="M12 5v14M5 12h14" strokeLinecap="round" />
                </svg>
              </button>
            ) : null}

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

            {!isChat ? <ViewModeToggle /> : null}

            <UserMenu
              userEmail={userEmail || identity?.email}
              userName={identity?.name}
              avatarUrl={identity?.avatarUrl}
              onOpenModeModal={() => setIsModeModalOpen(true)}
            />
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
