"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

export type NavItem = {
  href: string;
  label: string;
  description?: string;
  tour?: string;
};

export const PRIMARY_NAV: NavItem[] = [
  { href: "/chat", label: "Chat", tour: "open-chat" },
  { href: "/bots", label: "Bots" },
  { href: "/escritorio", label: "Escritório", description: "Equipe digital: salas, computadores e missões" },
  { href: "/cockpit", label: "Cockpit", tour: "open-cockpit" },
  { href: "/navegador", label: "Navegador" },
];

export const SECONDARY_NAV: NavItem[] = [
  { href: "/conectores", label: "Conectores", description: "Contas, permissões e ferramentas" },
  { href: "/personalizacao", label: "Personalização", description: "Identidade, personas e voz" },
  { href: "/modelos", label: "Modelos", description: "Catálogo e modo de operação" },
  { href: "/artemis", label: "Executores", description: "Máquinas e sessões de execução" },
  { href: "/planos", label: "Planos", description: "Uso, limites e cobrança" },
  { href: "/configuracoes", label: "Configurações", description: "Conta, segurança e preferências", tour: "settings-link" },
];

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

const itemClass =
  "px-3 py-1.5 rounded-lg transition-colors text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--base)]";
const activeClass =
  "px-3 py-1.5 rounded-lg transition-colors bg-[var(--base)] text-[var(--selo)] font-medium border border-[var(--border)]";

export function DesktopNav() {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMoreOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  const secondaryActive = SECONDARY_NAV.some((item) => isActive(pathname, item.href));

  return (
    <nav className="desktop-top-nav hidden md:flex items-center gap-1 text-xs" data-tour="nav-tabs" aria-label="Navegação principal">
      {PRIMARY_NAV.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          data-tour={item.tour}
          aria-current={isActive(pathname, item.href) ? "page" : undefined}
          className={isActive(pathname, item.href) ? activeClass : itemClass}
        >
          {item.label}
        </Link>
      ))}
      <div className="relative" ref={menuRef}>
        <button
          type="button"
          onClick={() => setMoreOpen((open) => !open)}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          className={`${secondaryActive ? activeClass : itemClass} flex items-center gap-1`}
        >
          Mais
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {moreOpen ? (
          <div
            role="menu"
            className="absolute right-0 top-full mt-2 w-64 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-1.5 shadow-2xl"
          >
            {SECONDARY_NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                role="menuitem"
                data-tour={item.tour}
                aria-current={isActive(pathname, item.href) ? "page" : undefined}
                className={`block rounded-lg px-3 py-2 transition-colors ${
                  isActive(pathname, item.href)
                    ? "bg-[var(--base)] text-[var(--selo)]"
                    : "text-[var(--text-primary)] hover:bg-[var(--base)]"
                }`}
              >
                <span className="block text-xs font-medium">{item.label}</span>
                {item.description ? (
                  <span className="mt-0.5 block text-[10px] text-[var(--text-muted)]">{item.description}</span>
                ) : null}
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </nav>
  );
}
