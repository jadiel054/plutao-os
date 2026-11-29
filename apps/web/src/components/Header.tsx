"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Bell, Command, Menu, Plus, Search } from "lucide-react";
import { useModelMode, getStatusColor } from "@/hooks/useModelMode";
import { UserMenu } from "@/components/UserMenu";
import { ModeControlModal } from "@/components/ModeControlModal";
import { ViewModeToggle } from "@/components/ViewModeToggle";
import { BrandMark } from "@/components/BrandMark";
import { GuestChatMigrate } from "@/components/GuestChatMigrate";
import { findNavEntry } from "@/lib/navigation";
import { cn } from "@/lib/ui/cn";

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
  const isChat = variant === "chat" || pathname === "/chat";
  const statusColor = getStatusColor(mode, isOnline);
  const current = findNavEntry(pathname);
  const modeLabel = mode === "auto" ? "Auto" : mode === "online" ? "Online" : "Offline";

  const openPalette = () => window.dispatchEvent(new CustomEvent("plutao:command"));

  return (
    <>
      <GuestChatMigrate email={userEmail} />
      <header className="sticky top-0 z-40 border-b border-[var(--v2-line)] bg-[rgba(8,12,10,0.72)] backdrop-blur-xl supports-[backdrop-filter]:bg-[rgba(8,12,10,0.58)]">
        <div className="flex h-[var(--topbar-h)] items-center gap-2 px-3 sm:gap-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            {isChat ? (
              <button
                type="button"
                onClick={onOpenMenu}
                className="icon-btn lg:hidden"
                aria-label="Abrir menu e histórico"
              >
                <Menu size={18} />
              </button>
            ) : null}

            <Link
              href={isChat ? "/chat" : "/chat"}
              className="flex min-w-0 items-center gap-2.5 rounded-xl transition-opacity hover:opacity-90"
            >
              <BrandMark size={26} className="lg:hidden" />
              <span className="hidden min-w-0 flex-col leading-none sm:flex lg:hidden">
                <span className="truncate text-[13px] font-semibold text-[var(--v2-text)]">
                  Plut<span className="text-[var(--selo)]">ão</span>
                </span>
                <span className="mt-1 truncate font-mono text-[8.5px] uppercase tracking-[0.18em] text-[var(--v2-text-3)]">
                  {isChat ? "Nix · Chat" : "Personal OS"}
                </span>
              </span>
            </Link>

            <div className="hidden min-w-0 items-center gap-2.5 lg:flex">
              {isChat ? (
                <>
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--selo)]/25 bg-[var(--selo)]/10">
                    <BrandMark size={20} />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-[var(--v2-text)]">Nix</p>
                    <p className="truncate font-mono text-[9px] uppercase tracking-[0.16em] text-[var(--v2-text-3)]">
                      Agente principal
                    </p>
                  </div>
                </>
              ) : (
                <>
                  {current ? (
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--v2-line)] bg-white/[0.03] text-[var(--v2-text-2)]">
                      <current.icon size={15} strokeWidth={1.8} />
                    </span>
                  ) : null}
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-[var(--v2-text)]">
                      {current?.label ?? "Plutão OS"}
                    </p>
                    <p className="truncate font-mono text-[9px] uppercase tracking-[0.16em] text-[var(--v2-text-3)]">
                      {current?.description ?? "Seu sistema operacional autônomo"}
                    </p>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="ml-auto flex items-center gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={openPalette}
              className="hidden h-9 items-center gap-2 rounded-xl border border-[var(--v2-line)] bg-white/[0.025] px-3 text-[11.5px] text-[var(--v2-text-3)] transition-colors hover:border-[var(--v2-line-strong)] hover:text-[var(--v2-text-2)] md:flex"
              aria-label="Buscar ou executar"
            >
              <Search size={14} />
              <span>Buscar…</span>
              <span className="ml-4 flex items-center gap-0.5 rounded border border-[var(--v2-line)] bg-black/25 px-1 py-0.5 font-mono text-[9px]">
                <Command size={9} />K
              </span>
            </button>
            <button
              type="button"
              onClick={openPalette}
              className="icon-btn md:hidden"
              aria-label="Buscar ou executar"
            >
              <Search size={18} />
            </button>

            {isChat && onNewChat ? (
              <button
                type="button"
                onClick={onNewChat}
                className="icon-btn"
                aria-label="Nova conversa"
                title="Nova conversa"
              >
                <Plus size={18} />
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => setIsModeModalOpen(true)}
              className={cn(
                "hidden items-center gap-1.5 rounded-full border border-[var(--v2-line)] bg-white/[0.025] px-2.5 py-1.5 text-[10.5px] font-medium text-[var(--v2-text-2)] transition-colors hover:border-[var(--v2-line-strong)] sm:flex",
                isOnline ? "" : "text-amber-300"
              )}
              title="Modo de operação (Online / Híbrido / Offline)"
            >
              <span className={cn("status-dot", statusColor)} />
              <span className="font-mono uppercase tracking-[0.08em]">{modeLabel}</span>
            </button>

            <Link
              href="/configuracoes?tab=notificacoes"
              className="icon-btn hidden sm:inline-flex"
              aria-label="Notificações"
              title="Notificações"
            >
              <Bell size={17} />
            </Link>

            <div className="hidden lg:block">
              <ViewModeToggle />
            </div>

            <UserMenu userEmail={userEmail} onOpenModeModal={() => setIsModeModalOpen(true)} />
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
