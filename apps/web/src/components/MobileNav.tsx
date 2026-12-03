"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { SECONDARY_NAV } from "@/components/DesktopNav";

const primaryItems = [
  { href: "/chat", label: "Chat", kind: "chat" as const },
  { href: "/bots", label: "Bots", kind: "bots" as const },
  { href: "/escritorio", label: "Escritório", kind: "escritorio" as const },
  { href: "/cockpit", label: "Cockpit", kind: "cockpit" as const },
  { href: "/navegador", label: "Navegador", kind: "navegador" as const },
];

function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function MobileNav() {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setMoreOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [moreOpen]);

  const moreActive = SECONDARY_NAV.some((item) => isActive(pathname, item.href));

  return (
    <>
      {moreOpen ? (
        <div className="sm:hidden fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Mais destinos">
          <button
            type="button"
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            aria-label="Fechar menu"
            onClick={() => setMoreOpen(false)}
          />
          <div className="absolute bottom-0 left-0 right-0 rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface-elevated)] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl">
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)]" />
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Mais</p>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                className="rounded-lg px-2 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--base)]"
              >
                Fechar
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {SECONDARY_NAV.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  data-tour={item.tour}
                  className={`rounded-xl border px-3 py-3 transition-colors ${
                    isActive(pathname, item.href)
                      ? "border-[var(--selo)]/40 bg-[var(--base)] text-[var(--selo)]"
                      : "border-[var(--border)] bg-[var(--base)]/40 text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                  }`}
                >
                  <span className="block text-sm font-medium">{item.label}</span>
                  {item.description ? (
                    <span className="mt-0.5 block text-[10px] leading-snug text-[var(--text-muted)]">
                      {item.description}
                    </span>
                  ) : null}
                </Link>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      <nav
        className="mobile-bottom-nav mobile-safe-bottom sm:hidden fixed bottom-0 left-0 right-0 z-40 bg-[var(--surface)]/95 backdrop-blur-md border-t border-[var(--border)] px-2 pt-1.5 shadow-lg"
        aria-label="Navegação móvel"
      >
        <div className="flex items-center justify-around max-w-lg mx-auto">
          {primaryItems.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-11 min-w-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 transition-colors ${
                  active ? "text-[var(--selo)]" : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                }`}
              >
                <span className="text-[11px] font-semibold tracking-wide uppercase opacity-90 h-5 flex items-center">
                  {item.kind === "chat" ? "Chat" : item.kind === "bots" ? "Bots" : item.kind === "escritorio" ? "Esc." : item.kind === "cockpit" ? "Ckpt" : "Nav"}
                </span>
                <span className="text-[10px] font-medium">{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            className={`flex min-h-11 min-w-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 transition-colors ${
              moreActive ? "text-[var(--selo)]" : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
            }`}
          >
            <span className="text-[11px] font-semibold tracking-wide uppercase opacity-90 h-5 flex items-center">
              Mais
            </span>
            <span className="text-[10px] font-medium">Menu</span>
          </button>
        </div>
      </nav>
    </>
  );
}
