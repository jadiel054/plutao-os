"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ChevronsLeft,
  ChevronsRight,
  Command,
  Plus,
  Radio,
  Settings2,
} from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { PLATFORM_NAV, PRIMARY_NAV, isNavActive } from "@/lib/navigation";
import { cn } from "@/lib/ui/cn";

const COLLAPSE_KEY = "plutao.sidebar.collapsed";

export function AppSidebar() {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [ready, setReady] = useState(false);
  const [email, setEmail] = useState<string>("");

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(COLLAPSE_KEY);
      if (stored === "1") setCollapsed(true);
    } catch {
      /* preferência indisponível */
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    document.documentElement.dataset.sidebar = collapsed ? "collapsed" : "expanded";
    try {
      window.localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
    } catch {
      /* preferência indisponível */
    }
  }, [collapsed, ready]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled) setEmail(data?.user?.email ?? "");
      })
      .catch(() => {
        /* sessão opcional */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openCommandPalette = () => {
    window.dispatchEvent(new CustomEvent("plutao:command"));
  };

  return (
    <aside
      className="sidebar fixed inset-y-0 left-0 z-50 hidden flex-col lg:flex"
      aria-label="Navegação principal"
    >
      <div className="flex h-[var(--topbar-h)] items-center justify-between px-4">
        <Link
          href="/chat"
          className={cn(
            "flex min-w-0 items-center gap-2.5 rounded-xl p-1 transition-opacity hover:opacity-90",
            collapsed && "mx-auto"
          )}
          title="Plutão OS"
        >
          <BrandMark size={30} />
          <span className={cn("sidebar-label flex flex-col leading-none", collapsed && "hidden")}>
            <span className="text-[15px] font-semibold tracking-tight text-[var(--v2-text)]">
              Plut<span className="text-[var(--selo)]">ão</span>
            </span>
            <span className="mt-1 font-mono text-[9px] uppercase tracking-[0.2em] text-[var(--v2-text-3)]">
              OS · Orbital
            </span>
          </span>
        </Link>
        <button
          type="button"
          onClick={() => setCollapsed((value) => !value)}
          className={cn("icon-btn h-8 w-8", collapsed && "hidden")}
          aria-label="Recolher barra lateral"
          title="Recolher barra lateral"
        >
          <ChevronsLeft size={16} />
        </button>
      </div>

      <div className="px-3">
        <button
          type="button"
          onClick={openCommandPalette}
          className={cn(
            "flex w-full items-center gap-2 rounded-xl border border-[var(--v2-line)] bg-white/[0.025] px-3 py-2 text-left text-xs text-[var(--v2-text-3)] transition-colors hover:border-[var(--v2-line-strong)] hover:text-[var(--v2-text-2)]",
            collapsed && "justify-center px-0"
          )}
          aria-label="Buscar ou executar comando"
        >
          <Command size={14} className="shrink-0" />
          <span className={cn("flex-1", collapsed && "hidden")}>Buscar ou executar…</span>
          <kbd
            className={cn(
              "rounded border border-[var(--v2-line)] bg-black/30 px-1.5 py-0.5 font-mono text-[9px] text-[var(--v2-text-3)]",
              collapsed && "hidden"
            )}
          >
            ⌘K
          </kbd>
        </button>
      </div>

      <div className="mt-4 flex-1 overflow-y-auto px-3 pb-3 [scrollbar-width:thin]">
        <div className={cn("mb-1 px-2", collapsed && "hidden")}>
          <span className="sidebar-section-label eyebrow">Trabalho</span>
        </div>
        <nav className="space-y-1">
          {PRIMARY_NAV.map((item) => {
            const active = isNavActive(pathname, item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                data-tour={item.tour}
                data-active={active}
                className="sidebar-link"
                title={collapsed ? item.label : undefined}
                aria-current={active ? "page" : undefined}
              >
                <span className="sidebar-icon">
                  <Icon size={16} strokeWidth={1.8} />
                </span>
                <span className="sidebar-label min-w-0 flex-1 truncate">{item.label}</span>
                {item.href === "/chat" && !collapsed ? (
                  <Plus size={13} className="sidebar-label text-[var(--v2-text-3)]" aria-hidden />
                ) : null}
              </Link>
            );
          })}
        </nav>

        {PLATFORM_NAV.map((group) => (
          <div key={group.label} className="mt-6">
            <div className={cn("mb-1 px-2", collapsed && "hidden")}>
              <span className="sidebar-section-label eyebrow">{group.label}</span>
            </div>
            <nav className="space-y-1">
              {group.items.map((item) => {
                const active = isNavActive(pathname, item.href);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    data-tour={item.tour}
                    data-active={active}
                    className="sidebar-link"
                    title={collapsed ? item.label : undefined}
                    aria-current={active ? "page" : undefined}
                  >
                    <span className="sidebar-icon">
                      <Icon size={16} strokeWidth={1.8} />
                    </span>
                    <span className="sidebar-label min-w-0 flex-1 truncate">{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>
        ))}
      </div>

      <div className="border-t border-[var(--v2-line)] p-3">
        <div
          className={cn(
            "mb-3 rounded-xl border border-[var(--selo)]/20 bg-[linear-gradient(135deg,rgba(61,190,130,0.13),rgba(61,190,130,0.02))] p-3",
            collapsed && "hidden"
          )}
        >
          <div className="flex items-center gap-2 text-[11px] font-semibold text-[#c9ffdf]">
            <Radio size={13} className="text-[var(--selo)]" />
            Nix operando
          </div>
          <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--v2-text-2)]">
            Missões, navegador e construção no mesmo runtime.
          </p>
        </div>

        <div className={cn("flex items-center gap-2 rounded-xl p-1", collapsed && "justify-center")}>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[var(--selo)] to-[#1d7a52] text-xs font-bold text-[#04120a]">
            {(email || "P").charAt(0).toUpperCase()}
          </span>
          <div className={cn("sidebar-footer-text min-w-0 flex-1", collapsed && "hidden")}>
            <p className="truncate text-[12px] font-medium text-[var(--v2-text)]">
              {email || "Operador Plutão"}
            </p>
            <p className="truncate font-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--v2-text-3)]">
              Workspace pessoal
            </p>
          </div>
          <Link
            href="/configuracoes"
            className={cn("icon-btn h-8 w-8", collapsed && "hidden")}
            aria-label="Configurações da conta"
            title="Configurações"
          >
            <Settings2 size={15} />
          </Link>
        </div>
        {collapsed ? (
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="icon-btn mx-auto mt-2 h-8 w-8"
            aria-label="Expandir barra lateral"
            title="Expandir barra lateral"
          >
            <ChevronsRight size={16} />
          </button>
        ) : null}
      </div>
    </aside>
  );
}
