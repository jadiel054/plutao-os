"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  NAV_SHORTCUTS,
  PRIMARY_NAV,
  SECONDARY_NAV,
  SECONDARY_NAV_GROUPS,
  isNavActive,
  type NavItem,
} from "@/lib/navigation/navModel";
import { CpuIcon, HomeIcon, MenuIcon, MessageSquareIcon, ServerIcon, UsersIcon } from "@/components/Icons";

/**
 * Barra inferior profissional (fatia 1): ícone animado com pílula do ativo,
 * entrada em sequência, menu "Mais" agrupado e expansível, toque longo nos
 * itens principais abre atalhos. Toque ≥44px, nada corta a 320px: o rótulo
 * só aparece inteiro no item ativo em telas muito estreitas via truncate.
 */

const ICONS: Record<string, () => React.ReactNode> = {
  "/chat": () => <MessageSquareIcon />,
  "/bots": () => <CpuIcon />,
  "/escritorio": () => <UsersIcon />,
  "/cockpit": () => <HomeIcon />,
  "/navegador": () => <ServerIcon />,
};

function NavButton({
  item,
  active,
  index,
  onLongPress,
}: {
  item: NavItem;
  active: boolean;
  index: number;
  onLongPress: (item: NavItem) => void;
}) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressedRef = useRef(false);

  function startPress() {
    longPressedRef.current = false;
    timerRef.current = setTimeout(() => {
      longPressedRef.current = true;
      onLongPress(item);
    }, 480);
  }
  function cancelPress() {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }

  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      aria-label={item.label}
      onPointerDown={startPress}
      onPointerUp={cancelPress}
      onPointerLeave={cancelPress}
      onPointerCancel={cancelPress}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        if (longPressedRef.current) event.preventDefault();
      }}
      className="plutao-stagger-in flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1"
      style={{ animationDelay: `${index * 45}ms` }}
    >
      <span
        className={`flex h-7 w-12 items-center justify-center rounded-full transition-all duration-300 ${
          active
            ? "scale-105 bg-[var(--selo)]/15 text-[var(--selo)]"
            : "text-[var(--text-muted)]"
        }`}
      >
        {ICONS[item.href]?.()}
      </span>
      <span
        className={`max-w-full truncate text-[11px] leading-none tracking-tight ${
          active ? "font-semibold text-[var(--selo)]" : "font-medium text-[var(--text-muted)]"
        }`}
      >
        {item.label}
      </span>
    </Link>
  );
}

export function MobileNav() {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ Trabalho: true, Conta: true });
  const [shortcutItem, setShortcutItem] = useState<NavItem | null>(null);

  useEffect(() => {
    setMoreOpen(false);
    setShortcutItem(null);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen && !shortcutItem) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMoreOpen(false);
        setShortcutItem(null);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [moreOpen, shortcutItem]);

  const moreActive = SECONDARY_NAV.some((item) => isNavActive(pathname, item.href));
  const shortcuts = shortcutItem ? (NAV_SHORTCUTS[shortcutItem.href] ?? []) : [];

  return (
    <>
      {moreOpen ? (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Mais destinos">
          <button
            type="button"
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            aria-label="Fechar menu"
            onClick={() => setMoreOpen(false)}
          />
          <div className="plutao-sheet-up absolute bottom-0 left-0 right-0 max-h-[calc(100dvh-3rem)] overflow-y-auto rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface-elevated)] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl">
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)]" />
            <div className="mb-1 flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Mais</p>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                className="min-h-11 rounded-lg px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--base)]"
              >
                Fechar
              </button>
            </div>
            {SECONDARY_NAV_GROUPS.map((group) => {
              const expanded = openGroups[group.title] ?? true;
              return (
                <section key={group.title} aria-label={group.title} className="mt-2">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpenGroups((value) => ({ ...value, [group.title]: !expanded }))}
                    className="flex min-h-11 w-full items-center justify-between rounded-xl px-2 text-left text-sm font-semibold text-[var(--text-primary)]"
                  >
                    {group.title}
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      aria-hidden
                      className={`text-[var(--text-muted)] transition-transform duration-300 ${expanded ? "rotate-180" : ""}`}
                    >
                      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  {expanded ? (
                    <div className="grid grid-cols-2 gap-2 pb-1">
                      {group.items.map((item, index) => (
                        <Link
                          key={item.href}
                          href={item.href}
                          data-tour={item.tour}
                          aria-current={isNavActive(pathname, item.href) ? "page" : undefined}
                          className={`plutao-stagger-in min-w-0 rounded-xl border px-3 py-3 transition-colors ${
                            isNavActive(pathname, item.href)
                              ? "border-[var(--selo)]/40 bg-[var(--base)] text-[var(--selo)]"
                              : "border-[var(--border)] bg-[var(--base)]/40 text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                          }`}
                          style={{ animationDelay: `${index * 40}ms` }}
                        >
                          <span className="block truncate text-sm font-medium">{item.label}</span>
                          {item.description ? (
                            <span className="mt-0.5 block text-xs leading-snug text-[var(--text-muted)]">
                              {item.description}
                            </span>
                          ) : null}
                        </Link>
                      ))}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        </div>
      ) : null}

      {shortcutItem ? (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label={`Atalhos de ${shortcutItem.label}`}>
          <button
            type="button"
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            aria-label="Fechar atalhos"
            onClick={() => setShortcutItem(null)}
          />
          <div className="plutao-sheet-up absolute bottom-0 left-0 right-0 rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface-elevated)] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl">
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)]" />
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Atalhos · {shortcutItem.label}
            </p>
            <div className="space-y-2">
              {shortcuts.map((shortcut, index) => (
                <Link
                  key={shortcut.href}
                  href={shortcut.href}
                  className="plutao-stagger-in flex min-h-11 min-w-0 flex-col justify-center rounded-xl border border-[var(--border)] bg-[var(--base)]/40 px-3 py-2 text-[var(--text-primary)]"
                  style={{ animationDelay: `${index * 40}ms` }}
                >
                  <span className="truncate text-sm font-medium">{shortcut.label}</span>
                  {shortcut.description ? (
                    <span className="truncate text-xs text-[var(--text-muted)]">{shortcut.description}</span>
                  ) : null}
                </Link>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      <nav
        className="mobile-bottom-nav mobile-safe-bottom fixed bottom-0 left-0 right-0 z-40 border-t border-[var(--border)] bg-[var(--surface)]/95 px-1 pt-1.5 shadow-lg backdrop-blur-md md:hidden"
        aria-label="Navegação móvel"
      >
        <div className="mx-auto flex max-w-lg items-stretch justify-around">
          {PRIMARY_NAV.map((item, index) => (
            <NavButton
              key={item.href}
              item={item}
              index={index}
              active={isNavActive(pathname, item.href)}
              onLongPress={setShortcutItem}
            />
          ))}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-label="Mais destinos"
            className="plutao-stagger-in flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1"
            style={{ animationDelay: `${PRIMARY_NAV.length * 45}ms` }}
          >
            <span
              className={`flex h-7 w-12 items-center justify-center rounded-full transition-all duration-300 ${
                moreActive ? "scale-105 bg-[var(--selo)]/15 text-[var(--selo)]" : "text-[var(--text-muted)]"
              }`}
            >
              <MenuIcon />
            </span>
            <span
              className={`text-xs leading-none ${
                moreActive ? "font-semibold text-[var(--selo)]" : "font-medium text-[var(--text-muted)]"
              }`}
            >
              Mais
            </span>
          </button>
        </div>
      </nav>
    </>
  );
}
