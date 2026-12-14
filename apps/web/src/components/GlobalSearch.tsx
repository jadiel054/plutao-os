"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { EmptyState, SkeletonList } from "@/components/ui/foundation";
import { useDraggableFloating } from "@/components/ui/useDraggableFloating";
import { filterSearchablePages } from "@/lib/navigation/navModel";

/**
 * Busca global (fatia 1 da frente de UX): acessível de qualquer tela.
 * Celular: pílula "Buscar" flutuando acima da barra inferior (busca embaixo,
 * referência @jorgedaweb). Web: botão no Header + Ctrl/Cmd+K. Acha página
 * (filtro local imediato), missão, bot e conversa (rota autenticada).
 *
 * Fatia B: a pílula do celular/APK é arrastável e recolhível para a borda
 * (posição salva neste aparelho; toque no recolhido reabre, sem abrir a
 * busca). No desktop ela não existe — o Buscar fica no Header + Ctrl/Cmd+K,
 * sem flutuar sobre o conteúdo.
 */

const SEARCH_PILL_SIZE = { width: 112, height: 44 };
const SEARCH_COLLAPSED_SIZE = { width: 44, height: 44 };

export const GLOBAL_SEARCH_EVENT = "plutao:open-global-search";

type SearchResult = { id: string; title: string; subtitle: string; href: string };
type SearchPayload = {
  missions: SearchResult[];
  bots: SearchResult[];
  conversations: SearchResult[];
};

const EMPTY: SearchPayload = { missions: [], bots: [], conversations: [] };

function SearchIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" strokeLinecap="round" />
    </svg>
  );
}

function ResultGroup({
  title,
  items,
  offset,
  onNavigate,
}: {
  title: string;
  items: SearchResult[];
  offset: number;
  onNavigate: () => void;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3 className="px-1 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {title}
      </h3>
      <ul className="space-y-1">
        {items.map((item, index) => (
          <li
            key={`${title}-${item.id}`}
            className="plutao-stagger-in"
            style={{ animationDelay: `${(offset + index) * 40}ms` }}
          >
            <Link
              href={item.href}
              onClick={onNavigate}
              className="flex min-h-11 min-w-0 flex-col justify-center rounded-xl border border-[var(--border)] bg-[var(--base)]/40 px-3 py-2 transition-colors hover:border-[var(--selo)]/40"
            >
              <span className="truncate text-sm font-medium text-[var(--text-primary)]">{item.title}</span>
              <span className="truncate text-xs text-[var(--text-muted)]">{item.subtitle}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function GlobalSearch() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchPayload>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef(0);
  const drag = useDraggableFloating({
    storageKey: "plutao:floating:global-search:v1",
    expandedSize: SEARCH_PILL_SIZE,
    collapsedSize: SEARCH_COLLAPSED_SIZE,
    label: "Botão Buscar",
    defaultPosition: (viewport, insets, size) => ({
      // Padrão de hoje: esquerda, acima da barra inferior.
      x: insets.left + 4,
      y: viewport.height - size.height - (insets.bottom + 8),
    }),
  });

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    function onOpen() {
      setOpen(true);
    }
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener(GLOBAL_SEARCH_EVENT, onOpen);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(GLOBAL_SEARCH_EVENT, onOpen);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const requestId = ++requestRef.current;
    setLoading(true);
    setFailed(false);
    const timer = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(query.trim())}`)
        .then(async (res) => {
          if (!res.ok) throw new Error("search failed");
          return (await res.json()) as SearchPayload;
        })
        .then((payload) => {
          if (requestRef.current !== requestId) return;
          setResults({
            missions: payload.missions ?? [],
            bots: payload.bots ?? [],
            conversations: payload.conversations ?? [],
          });
        })
        .catch(() => {
          if (requestRef.current !== requestId) return;
          setResults(EMPTY);
          setFailed(true);
        })
        .finally(() => {
          if (requestRef.current === requestId) setLoading(false);
        });
    }, 220);
    return () => clearTimeout(timer);
  }, [open, query]);

  const pages: SearchResult[] = filterSearchablePages(query).map((page) => ({
    id: page.href,
    title: page.label,
    subtitle: page.description ?? "Página",
    href: page.href,
  }));
  const nothingFound =
    !loading &&
    pages.length === 0 &&
    results.missions.length === 0 &&
    results.bots.length === 0 &&
    results.conversations.length === 0;

  return (
    <>
      {/* Busca embaixo no celular: pílula acima da barra inferior, à esquerda
          (a orbe de voz fica à direita). Arrastável/recolhível (fatia B):
          arrastar move e salva neste aparelho, empurrar até a borda ou
          segurar recolhe encostado só com o ícone, toque reabre. */}
      <span className="sr-only" role="status" aria-live="polite">
        {drag.announcement}
      </span>
      <button
        type="button"
        ref={(element) => {
          drag.elementRef.current = element;
        }}
        data-testid="global-search-pill"
        data-collapsed={drag.collapsed || undefined}
        onClick={(event) => drag.handleClick(event, () => setOpen(true))}
        aria-haspopup="dialog"
        aria-label={
          drag.collapsed
            ? "Reabrir botão Buscar recolhido na borda"
            : "Buscar missão, bot, conversa ou página"
        }
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End"
        title="Arraste para mover · segure ou empurre até a borda para recolher"
        style={drag.style}
        {...drag.handlers}
        className={`fixed z-40 flex min-h-11 touch-none select-none items-center gap-2 border border-[var(--border-strong)] bg-[var(--surface-elevated)]/95 text-sm text-[var(--text-secondary)] shadow-lg backdrop-blur-md [-webkit-touch-callout:none] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--selo)] md:hidden ${
          drag.dragging
            ? "transition-none"
            : "transition-[left,top,width,border-radius,transform] duration-200 motion-reduce:transition-none"
        } ${
          drag.position
            ? ""
            : "bottom-[calc(4.75rem+env(safe-area-inset-bottom))] left-3"
        } ${
          drag.collapsed
            ? `h-11 w-11 justify-center px-0 opacity-90 ${
                drag.edge === "left" ? "rounded-r-full" : "rounded-l-full"
              }`
            : "rounded-full px-4 active:scale-95"
        } ${drag.dragging ? "cursor-grabbing shadow-2xl" : "cursor-grab"} ${
          drag.pressing && !drag.dragging ? "scale-95" : ""
        }`}
      >
        <SearchIcon />
        {drag.collapsed ? <span className="sr-only">Buscar</span> : "Buscar"}
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-[90] flex items-end justify-center sm:items-start sm:pt-[10dvh]"
          role="dialog"
          aria-modal="true"
          aria-label="Busca global"
        >
          <button
            type="button"
            aria-label="Fechar busca"
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            onClick={close}
          />
          <div className="plutao-sheet-up relative flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col rounded-t-2xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:pb-4">
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-strong)] sm:hidden" />
            <label className="flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 text-[var(--text-muted)] focus-within:border-[var(--selo)]/50">
              <SearchIcon />
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Buscar missão, bot, conversa ou página"
                aria-label="Buscar missão, bot, conversa ou página"
                className="min-w-0 flex-1 bg-transparent text-base text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
              />
              <button
                type="button"
                onClick={close}
                className="min-h-11 shrink-0 rounded-lg px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface)]"
              >
                Fechar
              </button>
            </label>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {loading ? (
                <div className="pt-3" aria-label="Buscando">
                  <SkeletonList rows={4} />
                </div>
              ) : nothingFound ? (
                <div className="pt-3">
                  <EmptyState
                    title={failed ? "A busca não respondeu" : "Nada encontrado"}
                    description={
                      failed
                        ? "Não consegui buscar agora. As páginas abaixo continuam acessíveis pelo menu Mais."
                        : `Nenhuma missão, bot, conversa ou página com "${query.trim()}". Tente outra palavra ou abra o menu Mais.`
                    }
                  />
                </div>
              ) : (
                <>
                  <ResultGroup title="Páginas" items={pages} offset={0} onNavigate={close} />
                  <ResultGroup title="Missões" items={results.missions} offset={pages.length} onNavigate={close} />
                  <ResultGroup
                    title="Bots"
                    items={results.bots}
                    offset={pages.length + results.missions.length}
                    onNavigate={close}
                  />
                  <ResultGroup
                    title="Conversas"
                    items={results.conversations}
                    offset={pages.length + results.missions.length + results.bots.length}
                    onNavigate={close}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
