"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  PRIMARY_NAV,
  SECONDARY_NAV,
  SECONDARY_NAV_GROUPS,
  isNavActive,
  type NavItem,
} from "@/lib/navigation/navModel";
import { CpuIcon, HomeIcon, MessageSquareIcon, ServerIcon, UsersIcon } from "@/components/Icons";

export type { NavItem };
export { PRIMARY_NAV, SECONDARY_NAV };

/**
 * Navegação web (fatia 1): mesma identidade da barra do celular — ícone,
 * pílula do ativo animada e menu "Mais" agrupado (Trabalho/Conta).
 */

const ICONS: Record<string, () => React.ReactNode> = {
  "/chat": () => <MessageSquareIcon />,
  "/bots": () => <CpuIcon />,
  "/escritorio": () => <UsersIcon />,
  "/cockpit": () => <HomeIcon />,
  "/navegador": () => <ServerIcon />,
};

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

  const secondaryActive = SECONDARY_NAV.some((item) => isNavActive(pathname, item.href));

  const itemClass =
    "flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs transition-all duration-300 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--base)]";
  const activeClass =
    "flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-all duration-300 bg-[var(--selo)]/15 text-[var(--selo)] border border-[var(--selo)]/30";

  return (
    <nav className="desktop-top-nav hidden items-center gap-1 md:flex" data-tour="nav-tabs" aria-label="Navegação principal">
      {PRIMARY_NAV.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          data-tour={item.tour}
          aria-current={isNavActive(pathname, item.href) ? "page" : undefined}
          className={isNavActive(pathname, item.href) ? activeClass : itemClass}
        >
          <span aria-hidden className="[&>svg]:h-4 [&>svg]:w-4">{ICONS[item.href]?.()}</span>
          {item.label}
        </Link>
      ))}
      <div className="relative" ref={menuRef}>
        <button
          type="button"
          onClick={() => setMoreOpen((open) => !open)}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          className={secondaryActive ? activeClass : itemClass}
        >
          Mais
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
            className={`transition-transform duration-300 ${moreOpen ? "rotate-180" : ""}`}
          >
            <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {moreOpen ? (
          <div
            role="menu"
            className="plutao-sheet-up absolute right-0 top-full mt-2 w-72 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-2 shadow-2xl"
          >
            {SECONDARY_NAV_GROUPS.map((group) => (
              <section key={group.title} aria-label={group.title} className="pb-1">
                <h3 className="px-2 pb-1 pt-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {group.title}
                </h3>
                {group.items.map((item, index) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    role="menuitem"
                    data-tour={item.tour}
                    aria-current={isNavActive(pathname, item.href) ? "page" : undefined}
                    className={`plutao-stagger-in block min-h-11 rounded-xl px-3 py-2 transition-colors ${
                      isNavActive(pathname, item.href)
                        ? "bg-[var(--selo)]/15 text-[var(--selo)]"
                        : "text-[var(--text-primary)] hover:bg-[var(--base)]"
                    }`}
                    style={{ animationDelay: `${index * 35}ms` }}
                  >
                    <span className="block text-xs font-medium">{item.label}</span>
                    {item.description ? (
                      <span className="mt-0.5 block text-xs text-[var(--text-muted)]">{item.description}</span>
                    ) : null}
                  </Link>
                ))}
              </section>
            ))}
          </div>
        ) : null}
      </div>
    </nav>
  );
}
