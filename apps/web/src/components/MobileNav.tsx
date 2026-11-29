"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ChevronRight,
  Command,
  LogOut,
  Menu,
  Mic,
  Moon,
  Search,
  Settings,
  X,
} from "lucide-react";
import { MOBILE_TABS, PLATFORM_NAV, isNavActive } from "@/lib/navigation";
import { readAppearancePrefs, writeAppearancePrefs } from "@/lib/appearance";
import { cn } from "@/lib/ui/cn";

function buzz() {
  try {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate(6);
  } catch {
    /* vibração opcional */
  }
}

export function MobileNav() {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const [email, setEmail] = useState("");

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setEmail(data?.user?.email ?? ""))
      .catch(() => {});
  }, []);

  const moreActive = PLATFORM_NAV.some((group) =>
    group.items.some((item) => isNavActive(pathname, item.href))
  );

  const toggleTheme = () => {
    const current = readAppearancePrefs().theme ?? "dark";
    writeAppearancePrefs({ theme: current === "light" ? "dark" : "light" });
    buzz();
  };

  return (
    <>
      {moreOpen ? (
        <div className="fixed inset-0 z-[100] lg:hidden" role="dialog" aria-modal="true" aria-label="Mais destinos">
          <button
            type="button"
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            aria-label="Fechar menu"
            onClick={() => setMoreOpen(false)}
          />
          <div className="absolute bottom-0 left-0 right-0 max-h-[88dvh] overflow-y-auto rounded-t-[28px] border-t border-[var(--v2-line-strong)] bg-[var(--v2-panel)] pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[var(--v2-line)] bg-[var(--v2-panel)]/95 px-5 py-4 backdrop-blur-xl">
              <div>
                <p className="eyebrow">Plutão OS</p>
                <p className="mt-0.5 text-sm font-semibold text-[var(--v2-text)]">Tudo no seu cockpit</p>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    window.dispatchEvent(new CustomEvent("plutao:voice"));
                  }}
                  className="icon-btn"
                  aria-label="Assistência por voz"
                  title="Falar com a Nix"
                >
                  <Mic size={18} />
                </button>
                <button
                  type="button"
                  onClick={() => setMoreOpen(false)}
                  className="icon-btn"
                  aria-label="Fechar menu"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="space-y-5 px-4 py-4">
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  window.dispatchEvent(new CustomEvent("plutao:command"));
                }}
                className="flex w-full items-center gap-3 rounded-2xl border border-[var(--v2-line)] bg-white/[0.03] px-4 py-3 text-left"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--selo)]/12 text-[var(--selo)]">
                  <Search size={17} />
                </span>
                <span className="flex-1">
                  <span className="block text-[13px] font-medium text-[var(--v2-text)]">
                    Buscar ou executar
                  </span>
                  <span className="block text-[11px] text-[var(--v2-text-3)]">
                    Páginas, ações e integrações
                  </span>
                </span>
                <Command size={15} className="text-[var(--v2-text-3)]" />
              </button>

              {PLATFORM_NAV.map((group) => (
                <section key={group.label} className="space-y-2">
                  <p className="eyebrow px-1">{group.label}</p>
                  <div className="grid grid-cols-2 gap-2">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const active = isNavActive(pathname, item.href);
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          data-tour={item.tour}
                          onClick={buzz}
                          className={cn(
                            "rounded-2xl border p-3 transition-colors",
                            active
                              ? "border-[var(--selo)]/40 bg-[var(--selo)]/10"
                              : "border-[var(--v2-line)] bg-white/[0.02] hover:border-[var(--v2-line-strong)]"
                          )}
                        >
                          <span
                            className={cn(
                              "flex h-8 w-8 items-center justify-center rounded-lg border",
                              active
                                ? "border-[var(--selo)]/30 bg-[var(--selo)]/15 text-[var(--selo)]"
                                : "border-[var(--v2-line)] bg-white/[0.03] text-[var(--v2-text-2)]"
                            )}
                          >
                            <Icon size={15} strokeWidth={1.8} />
                          </span>
                          <span className="mt-2 block text-[12.5px] font-medium text-[var(--v2-text)]">
                            {item.label}
                          </span>
                          <span className="mt-0.5 block text-[10px] leading-snug text-[var(--v2-text-3)]">
                            {item.description}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              ))}

              <section className="flex items-center justify-between rounded-2xl border border-[var(--v2-line)] bg-white/[0.02] px-4 py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[var(--selo)] to-[#1d7a52] text-xs font-bold text-[#04120a]">
                    {(email || "P").charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[12.5px] font-medium text-[var(--v2-text)]">
                      {email || "Operador Plutão"}
                    </p>
                    <p className="text-[10px] text-[var(--v2-text-3)]">Sessão ativa neste dispositivo</p>
                  </div>
                </div>
                <Link href="/configuracoes" className="icon-btn" aria-label="Configurações">
                  <Settings size={17} />
                </Link>
              </section>

              <div className="flex gap-2">
                <button type="button" onClick={toggleTheme} className="btn btn-secondary flex-1">
                  <Moon size={15} />
                  Alternar tema
                </button>
                <Link href="/ajuda" className="btn btn-ghost">
                  Ajuda
                  <ChevronRight size={14} />
                </Link>
              </div>

              <form action="/api/auth/logout" method="post">
                <button type="submit" className="btn btn-ghost w-full text-rose-300">
                  <LogOut size={15} />
                  Sair da conta
                </button>
              </form>
            </div>
          </div>
        </div>
      ) : null}

      <nav className="mobile-tabbar lg:hidden" aria-label="Navegação móvel">
        {MOBILE_TABS.map((item) => {
          const active = isNavActive(pathname, item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={buzz}
              data-active={active}
              aria-current={active ? "page" : undefined}
              className="mobile-tab"
            >
              <Icon size={20} strokeWidth={active ? 2.1 : 1.7} />
              <span>{item.href === "/navegador" ? "Web" : item.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => {
            buzz();
            setMoreOpen(true);
          }}
          data-active={moreActive || moreOpen}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          className="mobile-tab"
        >
          <Menu size={20} strokeWidth={moreActive ? 2.1 : 1.7} />
          <span>Mais</span>
        </button>
      </nav>
    </>
  );
}
