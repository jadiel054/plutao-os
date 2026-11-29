"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Bot,
  CornerDownLeft,
  MessageSquarePlus,
  Moon,
  Plug,
  Search,
  Sparkles,
  Target,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ALL_NAV } from "@/lib/navigation";
import { readAppearancePrefs, writeAppearancePrefs } from "@/lib/appearance";
import { cn } from "@/lib/ui/cn";

type CommandItem = {
  id: string;
  label: string;
  description: string;
  href?: string;
  icon: LucideIcon;
  action?: () => void;
  group: string;
  keywords?: string;
};

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setActiveIndex(0);
  }, []);

  const toggleTheme = useCallback(() => {
    const current = readAppearancePrefs().theme ?? "dark";
    writeAppearancePrefs({ theme: current === "light" ? "dark" : "light" });
  }, []);

  const items = useMemo<CommandItem[]>(() => {
    const navItems: CommandItem[] = ALL_NAV.map((entry) => ({
      id: `nav:${entry.href}`,
      label: entry.label,
      description: entry.description,
      href: entry.href,
      icon: entry.icon,
      group: "Navegar",
      keywords: entry.description,
    }));

    const actions: CommandItem[] = [
      {
        id: "action:new-chat",
        label: "Nova conversa",
        description: "Abrir o Chat com uma sessão limpa",
        href: "/chat?new=1",
        icon: MessageSquarePlus,
        group: "Ações rápidas",
        keywords: "chat nix conversa criar",
      },
      {
        id: "action:new-mission",
        label: "Nova missão",
        description: "Criar uma missão no Cockpit",
        href: "/cockpit?nova=1",
        icon: Target,
        group: "Ações rápidas",
        keywords: "missão objetivo cockpit executar",
      },
      {
        id: "action:new-bot",
        label: "Criar bot",
        description: "Abrir o criador de assistentes independentes",
        href: "/bots?novo=1",
        icon: Bot,
        group: "Ações rápidas",
        keywords: "bot agente assistente criar",
      },
      {
        id: "action:connect",
        label: "Conectar um serviço",
        description: "Abrir o catálogo de conectores",
        href: "/conectores",
        icon: Plug,
        group: "Ações rápidas",
        keywords: "github vercel slack meta integração",
      },
      {
        id: "action:personas",
        label: "Ajustar personas",
        description: "Identidade, voz e comportamento do agente",
        href: "/personalizacao",
        icon: Sparkles,
        group: "Ações rápidas",
        keywords: "personalização aparência tema",
      },
      {
        id: "action:theme",
        label: "Alternar tema claro/escuro",
        description: "Muda a aparência imediatamente neste dispositivo",
        icon: Moon,
        action: toggleTheme,
        group: "Ações rápidas",
        keywords: "tema claro escuro aparência",
      },
    ];

    return [...actions, ...navItems];
  }, [toggleTheme]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return items;
    return items.filter((item) =>
      `${item.label} ${item.description} ${item.keywords ?? ""}`.toLowerCase().includes(term)
    );
  }, [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
      if (event.key === "Escape") close();
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("plutao:command", onOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("plutao:command", onOpen);
    };
  }, [close]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  const run = useCallback(
    (item: CommandItem) => {
      close();
      if (item.action) {
        item.action();
        return;
      }
      if (item.href) router.push(item.href);
    },
    [close, router]
  );

  if (!open) return null;

  const groups = filtered.reduce<Record<string, CommandItem[]>>((acc, item) => {
    (acc[item.group] ??= []).push(item);
    return acc;
  }, {});

  let flatIndex = -1;

  return (
    <div
      className="command-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Buscar ou executar comando"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="command-panel">
        <div className="flex items-center gap-3 border-b border-[var(--v2-line)] px-4 py-3.5">
          <Search size={18} className="shrink-0 text-[var(--v2-text-3)]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((index) => Math.min(index + 1, filtered.length - 1));
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(index - 1, 0));
              }
              if (event.key === "Enter" && filtered[activeIndex]) {
                event.preventDefault();
                run(filtered[activeIndex]);
              }
            }}
            placeholder="Buscar páginas, ações, conectores…"
            className="w-full bg-transparent text-sm text-[var(--v2-text)] outline-none placeholder:text-[var(--v2-text-3)]"
            aria-label="Buscar comando"
          />
          <kbd className="rounded border border-[var(--v2-line)] bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-[var(--v2-text-3)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[52vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-[var(--v2-text-3)]">
              Nenhum resultado para “{query}”.
            </p>
          ) : (
            Object.entries(groups).map(([group, groupItems]) => (
              <div key={group} className="mb-1">
                <p className="px-3 pb-1 pt-2 font-mono text-[9.5px] uppercase tracking-[0.18em] text-[var(--v2-text-3)]">
                  {group}
                </p>
                {groupItems.map((item) => {
                  flatIndex += 1;
                  const index = flatIndex;
                  const active = index === activeIndex;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => run(item)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                        active ? "bg-[var(--selo)]/12 text-[var(--v2-text)]" : "text-[var(--v2-text-2)] hover:bg-white/[0.04]"
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border",
                          active
                            ? "border-[var(--selo)]/30 bg-[var(--selo)]/15 text-[var(--selo)]"
                            : "border-[var(--v2-line)] bg-white/[0.025] text-[var(--v2-text-3)]"
                        )}
                      >
                        <Icon size={15} strokeWidth={1.8} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium">{item.label}</span>
                        <span className="block truncate text-[11px] text-[var(--v2-text-3)]">
                          {item.description}
                        </span>
                      </span>
                      {active ? (
                        <CornerDownLeft size={14} className="shrink-0 text-[var(--v2-text-3)]" />
                      ) : item.href ? (
                        <ArrowRight size={13} className="shrink-0 text-[var(--v2-text-3)]/60" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--v2-line)] px-4 py-2 text-[10px] text-[var(--v2-text-3)]">
          <span className="flex items-center gap-3">
            <span>↑↓ navegar</span>
            <span>↵ abrir</span>
          </span>
          <span className="font-mono">Plutão OS · Comandos</span>
        </div>
      </div>
    </div>
  );
}
