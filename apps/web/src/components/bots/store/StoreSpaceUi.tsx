"use client";

/**
 * Peças de apresentação do espaço do Bot Loja (UX fatia 3):
 *  - barra de abas profissional (indicador que desliza acompanhando a
 *    aba ativa, ícone que anima, deslizar entre abas por swipe);
 *  - números rolando nos contadores (coletados, aprovados, conversão).
 *
 * Só apresentação: nenhuma lógica de coleta/publicação/cofre aqui.
 * Toque ≥44px, nada corta a 320px (5 abas dividem a largura, rótulo
 * trunca em vez de estourar), movimento respeita prefers-reduced-motion.
 */
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react";

export type StoreTab = "fila" | "computador" | "chat" | "cofre" | "conversao";

export const STORE_TABS: Array<{ id: StoreTab; label: string }> = [
  { id: "fila", label: "Fila" },
  { id: "computador", label: "Computador" },
  { id: "chat", label: "Chat" },
  { id: "cofre", label: "Cofre" },
  { id: "conversao", label: "Conversão" },
];

/** Próxima aba no deslize: direção +1 (esquerda) / -1 (direita). */
export function nextStoreTab(current: StoreTab, direction: 1 | -1): StoreTab {
  const index = STORE_TABS.findIndex((tab) => tab.id === current);
  const next = Math.min(
    STORE_TABS.length - 1,
    Math.max(0, (index < 0 ? 0 : index) + direction)
  );
  return STORE_TABS[next].id;
}

function TabIcon({ tab, active }: { tab: StoreTab; active: boolean }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: active ? 2.4 : 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    className: `shrink-0 transition-transform duration-300 motion-reduce:transition-none ${
      active ? "scale-110 -translate-y-px" : "scale-100"
    }`,
  };
  switch (tab) {
    case "fila":
      return (
        <svg {...common}>
          <path d="M8 6h13M8 12h13M8 18h13" />
          <path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01" strokeWidth={3} />
        </svg>
      );
    case "computador":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="12" rx="2" />
          <path d="M9 20h6M12 16v4" />
        </svg>
      );
    case "chat":
      return (
        <svg {...common}>
          <path d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12Z" />
        </svg>
      );
    case "cofre":
      return (
        <svg {...common}>
          <rect x="5" y="11" width="14" height="9" rx="2" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
          <circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case "conversao":
      return (
        <svg {...common}>
          <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
        </svg>
      );
  }
}

export function StoreTabBar({
  activeTab,
  onChange,
}: {
  activeTab: StoreTab;
  onChange: (tab: StoreTab) => void;
}) {
  const activeIndex = Math.max(
    0,
    STORE_TABS.findIndex((tab) => tab.id === activeTab)
  );
  return (
    <nav
      aria-label="Abas do espaço do Bot Loja"
      role="tablist"
      className="relative flex rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1"
    >
      {/* Indicador que desliza acompanhando a aba ativa. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-1 left-1 rounded-xl bg-[var(--selo)] transition-transform duration-300 ease-out motion-reduce:transition-none"
        style={{
          width: `calc((100% - 0.5rem) / ${STORE_TABS.length})`,
          transform: `translateX(${activeIndex * 100}%)`,
        }}
      />
      {STORE_TABS.map((tab, index) => {
        const active = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") onChange(nextStoreTab(tab.id, 1));
              if (event.key === "ArrowLeft") onChange(nextStoreTab(tab.id, -1));
            }}
            className={`relative z-10 flex min-h-11 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-0.5 py-1.5 text-[11px] font-semibold sm:text-xs transition-colors duration-300 motion-reduce:transition-none sm:flex-row sm:gap-1.5 sm:px-2 ${
              active
                ? "text-[var(--base)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
            style={{ transitionDelay: `${index * 20}ms` }}
          >
            <span key={active ? "ativa" : "inativa"} className={active ? "plutao-tab-icon-in inline-flex" : "inline-flex"}>
              <TabIcon tab={tab.id} active={active} />
            </span>
            <span className="max-w-full truncate leading-tight">{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

/**
 * Área de conteúdo com deslize entre abas: swipe horizontal troca de
 * aba, sem atrapalhar rolagem vertical nem campos de formulário.
 */
export function StoreSwipeArea({
  activeTab,
  onChange,
  children,
}: {
  activeTab: StoreTab;
  onChange: (tab: StoreTab) => void;
  children: ReactNode;
}) {
  const startRef = useRef<{ x: number; y: number } | null>(null);

  const onTouchStart = (event: ReactTouchEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, video, [data-no-swipe]")) {
      startRef.current = null;
      return;
    }
    const touch = event.touches[0];
    startRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const onTouchEnd = (event: ReactTouchEvent) => {
    const start = startRef.current;
    startRef.current = null;
    if (!start) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    // Só deslize claramente horizontal conta como troca de aba.
    if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    onChange(nextStoreTab(activeTab, dx < 0 ? 1 : -1));
  };

  return (
    <div
      key={activeTab}
      className="plutao-stagger-in space-y-4"
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      {children}
    </div>
  );
}

/** Valor intermediário do número rolando (ease-out), para teste. */
export function rollingValueAt(from: number, to: number, progress: number): number {
  const clamped = Math.min(1, Math.max(0, progress));
  const eased = 1 - Math.pow(1 - clamped, 3);
  return Math.round(from + (to - from) * eased);
}

/**
 * Contador com número rolando: quando o valor muda (ou na primeira
 * exibição), ele rola até o novo em vez de pular. Sem movimento para
 * quem prefere reduced-motion.
 */
export function RollingNumber({
  value,
  className = "",
}: {
  value: number;
  className?: string;
}) {
  const [shown, setShown] = useState(0);
  const fromRef = useRef(0);

  useEffect(() => {
    const from = fromRef.current;
    if (from === value) {
      setShown(value);
      return;
    }
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      fromRef.current = value;
      setShown(value);
      return;
    }
    let frame = 0;
    const startedAt = performance.now();
    const duration = 600;
    const tick = (now: number) => {
      const progress = (now - startedAt) / duration;
      const current = rollingValueAt(from, value, progress);
      setShown(current);
      if (progress < 1) {
        frame = requestAnimationFrame(tick);
      } else {
        fromRef.current = value;
        setShown(value);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return (
    <span className={`tabular-nums ${className}`} aria-label={String(value)}>
      {shown.toLocaleString("pt-BR")}
    </span>
  );
}
