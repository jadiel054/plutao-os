"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  CircleHelp,
  CreditCard,
  LogOut,
  Settings,
  Sparkles,
  UserRound,
  Zap,
} from "lucide-react";

export interface UserMenuProps {
  userEmail?: string;
  onOpenModeModal?: () => void;
}

const menuItem =
  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12px] text-[var(--v2-text-2)] transition-colors hover:bg-white/[0.05] hover:text-[var(--v2-text)]";

export function UserMenu({ userEmail, onOpenModeModal }: UserMenuProps) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setIsOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/login");
    } catch {
      router.replace("/login");
    } finally {
      setLoggingOut(false);
    }
  };

  const initial = userEmail ? userEmail.charAt(0).toUpperCase() : "P";
  const displayName = userEmail ? userEmail.split("@")[0] : "Operador";

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-2 rounded-xl border border-transparent p-1 transition-colors hover:border-[var(--v2-line)] hover:bg-white/[0.035]"
        aria-label="Menu do usuário"
        aria-expanded={isOpen}
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[var(--selo)] to-[#1d7a52] text-[11px] font-bold text-[#04120a] shadow-[0_0_0_1px_rgba(255,255,255,0.12)]">
          {initial}
        </span>
        <span className="hidden max-w-[110px] truncate text-[12px] font-medium text-[var(--v2-text-2)] sm:inline">
          {displayName}
        </span>
      </button>

      {isOpen ? (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/35 backdrop-blur-[1px]"
            onClick={() => setIsOpen(false)}
            aria-hidden="true"
          />
          <div className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-2xl border border-[var(--v2-line-strong)] bg-[var(--v2-panel)] shadow-[var(--shadow-2)]">
            <div className="flex items-center gap-3 border-b border-[var(--v2-line)] px-4 py-3.5">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-[var(--selo)] to-[#1d7a52] text-sm font-bold text-[#04120a]">
                {initial}
              </span>
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold text-[var(--v2-text)]">{displayName}</p>
                <p className="truncate text-[11px] text-[var(--v2-text-3)]">
                  {userEmail || "Sessão ativa"}
                </p>
              </div>
            </div>

            <div className="p-1.5">
              <Link href="/configuracoes" onClick={() => setIsOpen(false)} className={menuItem}>
                <UserRound size={15} />
                Conta e perfil
              </Link>
              <Link href="/personalizacao" onClick={() => setIsOpen(false)} className={menuItem}>
                <Sparkles size={15} />
                Personalização
              </Link>
              <Link href="/configuracoes" onClick={() => setIsOpen(false)} className={menuItem}>
                <Settings size={15} />
                Configurações
              </Link>
              {onOpenModeModal ? (
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    onOpenModeModal();
                  }}
                  className={menuItem}
                >
                  <Zap size={15} />
                  Modo de IA
                </button>
              ) : null}
            </div>

            <div className="border-t border-[var(--v2-line)] p-1.5">
              <Link href="/planos" onClick={() => setIsOpen(false)} className={menuItem}>
                <CreditCard size={15} />
                Planos e uso
              </Link>
              <Link href="/ajuda" onClick={() => setIsOpen(false)} className={menuItem}>
                <CircleHelp size={15} />
                Central de ajuda
              </Link>
            </div>

            <div className="border-t border-[var(--v2-line)] p-1.5">
              <button
                type="button"
                disabled={loggingOut}
                onClick={handleLogout}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12px] text-rose-300 transition-colors hover:bg-rose-500/10 disabled:opacity-50"
              >
                {loggingOut ? (
                  <>
                    <span className="h-3 w-3 animate-spin rounded-full border-2 border-rose-300/30 border-t-rose-300" />
                    Saindo…
                  </>
                ) : (
                  <>
                    <LogOut size={15} />
                    Sair da conta
                  </>
                )}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
