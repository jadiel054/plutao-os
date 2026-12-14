"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react";

/**
 * Micro-interações (fatia pós-UX 7, referências @gfx.om/@jorgedaweb):
 * ajuda contextual "?", visto de sucesso se desenhando, texto
 * expansível, stepper, zoom de foto, pull to refresh e scroll to top.
 * Tudo com tokens da paleta, toque ≥44px, nada corta a 320px e
 * reduced-motion respeitado no CSS (globals.css, classes plutao-*).
 */


export type HelpTipPlacement = {
  /** Deslocamento horizontal do balão em relação à âncora (px). */
  left: number;
  /** True quando não cabe abaixo e abre acima da âncora. */
  above: boolean;
};

/**
 * Posição do balão de ajuda sem cortar na tela: clamp horizontal com
 * margem da viewport e flip para cima quando falta espaço abaixo
 * (e há mais espaço acima). Puro para teste.
 */
export function helpTipPlacement(input: {
  anchorLeft: number;
  anchorTop: number;
  anchorBottom: number;
  tipWidth: number;
  tipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): HelpTipPlacement {
  const margin = input.margin ?? 8;
  const maxLeft = Math.max(margin, input.viewportWidth - margin - input.tipWidth);
  const clampedLeft = Math.min(Math.max(input.anchorLeft, margin), maxLeft);
  const spaceBelow = input.viewportHeight - input.anchorBottom;
  const spaceAbove = input.anchorTop;
  const above = spaceBelow < input.tipHeight + margin && spaceAbove > spaceBelow;
  return { left: clampedLeft - input.anchorLeft, above };
}

/**
 * Ajuda contextual discreta: "?" pequeno ao lado do rótulo; toque abre
 * explicação curta, toque fora/Esc fecha. A área de toque é 44px sem
 * inflar o layout (margem negativa vertical).
 */
export function HelpTip({
  label,
  children,
}: {
  /** Nome do conceito explicado (vira o aria-label do botão). */
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<HelpTipPlacement | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const tipId = useId();

  // Mede âncora + balão e encaixa na viewport (clamp/flip) antes de pintar;
  // recalcula em resize/scroll enquanto aberto.
  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null);
      return;
    }
    const place = () => {
      const anchor = wrapRef.current?.getBoundingClientRect();
      const tip = tipRef.current;
      if (!anchor || !tip) return;
      setPlacement(
        helpTipPlacement({
          anchorLeft: anchor.left,
          anchorTop: anchor.top,
          anchorBottom: anchor.bottom,
          tipWidth: tip.offsetWidth,
          tipHeight: tip.offsetHeight,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        })
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={wrapRef} className="relative inline-flex align-middle">
      <button
        type="button"
        aria-label={`O que é: ${label}`}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onClick={() => setOpen((value) => !value)}
        className="plutao-press -my-3 flex h-11 w-8 items-center justify-center"
      >
        <span
          aria-hidden
          className={`flex h-5 w-5 items-center justify-center rounded-full border text-[11px] font-bold leading-none transition-colors ${
            open
              ? "border-[var(--selo)] bg-[var(--selo)] text-[var(--base)]"
              : "border-[var(--border-strong)] text-[var(--text-muted)]"
          }`}
        >
          ?
        </span>
      </button>
      {open ? (
        <span
          ref={tipRef}
          id={tipId}
          role="note"
          style={{
            left: placement?.left ?? 0,
            visibility: placement ? "visible" : "hidden",
          }}
          className={`plutao-pop-in absolute z-50 block max-h-[60dvh] w-60 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-[var(--text-secondary)] shadow-2xl ${
            placement?.above
              ? "bottom-[calc(100%+0.25rem)]"
              : "top-[calc(100%+0.25rem)]"
          }`}
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}

/** Visto de sucesso se desenhando (círculo + check em traço animado). */
export function SuccessCheck({ size = 20 }: { size?: number }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="plutao-check-draw shrink-0"
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="var(--success)"
        strokeWidth="2"
        className="plutao-check-circle"
      />
      <path
        d="M8 12.5l2.6 2.6L16 9.5"
        stroke="var(--success)"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="plutao-check-mark"
      />
    </svg>
  );
}

/** Texto longo recolhido com "Ver mais" — roteiro/legenda sem parede. */
export function ExpandableText({
  text,
  lines = 4,
  className = "",
}: {
  text: string;
  lines?: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const isLong = text.length > 280 || text.split("\n").length > lines + 2;
  if (!isLong) {
    return <p className={`whitespace-pre-wrap ${className}`}>{text}</p>;
  }
  return (
    <div>
      <p
        className={`whitespace-pre-wrap ${className}`}
        style={
          open
            ? undefined
            : {
                display: "-webkit-box",
                WebkitBoxOrient: "vertical",
                WebkitLineClamp: lines,
                overflow: "hidden",
              }
        }
      >
        {text}
      </p>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="plutao-press flex min-h-11 items-center gap-1 text-xs font-semibold text-[var(--selo)]"
      >
        {open ? "Ver menos" : "Ver mais"}
        <span
          aria-hidden
          className={`inline-block transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        >
          ▾
        </span>
      </button>
    </div>
  );
}

export function clampStepperValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Stepper − valor + para número pequeno (teto de mandato). */
export function Stepper({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id?: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const clamped = clampStepperValue(value, min, max);
  return (
    <div className="flex items-stretch gap-2">
      <button
        type="button"
        aria-label={`Diminuir ${label}`}
        disabled={clamped <= min}
        onClick={() => onChange(clampStepperValue(clamped - 1, min, max))}
        className="plutao-press flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--base)] text-lg font-semibold text-[var(--text-primary)] disabled:opacity-40"
      >
        −
      </button>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={Number.isFinite(value) ? value : ""}
        aria-label={label}
        onChange={(event) => onChange(Number(event.target.value))}
        onBlur={() => onChange(clamped)}
        className="min-h-11 w-20 rounded-xl border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-center text-base text-[var(--text-primary)]"
      />
      <button
        type="button"
        aria-label={`Aumentar ${label}`}
        disabled={clamped >= max}
        onClick={() => onChange(clampStepperValue(clamped + 1, min, max))}
        className="plutao-press flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--base)] text-lg font-semibold text-[var(--text-primary)] disabled:opacity-40"
      >
        +
      </button>
    </div>
  );
}

/** Foto do produto: toque amplia em tela cheia, toque/Esc fecha. */
export function ZoomableImage({
  src,
  alt,
  className = "",
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        aria-label={`Ampliar foto${alt ? `: ${alt}` : ""}`}
        onClick={() => setOpen(true)}
        className="plutao-press shrink-0 cursor-zoom-in"
      >
        {/* Foto externa do anúncio: img simples, sem otimizador. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" className={className} />
      </button>
      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={alt || "Foto ampliada"}
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/85 p-4"
          onClick={() => setOpen(false)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={alt}
            referrerPolicy="no-referrer"
            className="plutao-pop-in max-h-[85dvh] max-w-[92vw] rounded-2xl object-contain"
          />
          <button
            type="button"
            aria-label="Fechar foto ampliada"
            onClick={() => setOpen(false)}
            className="plutao-press absolute right-3 top-[calc(0.75rem+env(safe-area-inset-top))] flex h-11 w-11 items-center justify-center rounded-full border border-white/30 bg-black/50 text-xl text-white"
          >
            ×
          </button>
        </div>
      ) : null}
    </>
  );
}

export const PULL_REFRESH_THRESHOLD = 64;

export function pullRefreshDistance(startY: number, currentY: number): number {
  return Math.min(96, Math.max(0, (currentY - startY) * 0.5));
}

/**
 * Pull to refresh da lista viva: puxar do topo (scroll em 0) mostra o
 * indicador; passar do limiar e soltar atualiza. Não sequestra o
 * scroll normal nem o gesto lateral das abas (só vertical, do topo).
 */
export function PullToRefresh({
  onRefresh,
  children,
}: {
  onRefresh: () => Promise<void> | void;
  children: ReactNode;
}) {
  const startYRef = useRef<number | null>(null);
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const onTouchStart = useCallback((event: ReactTouchEvent) => {
    startYRef.current =
      window.scrollY <= 0 && event.touches.length === 1 ? event.touches[0].clientY : null;
  }, []);

  const onTouchMove = useCallback((event: ReactTouchEvent) => {
    if (startYRef.current === null || refreshing) return;
    setPull(pullRefreshDistance(startYRef.current, event.touches[0].clientY));
  }, [refreshing]);

  const onTouchEnd = useCallback(() => {
    const distance = pull;
    startYRef.current = null;
    setPull(0);
    if (distance >= PULL_REFRESH_THRESHOLD && !refreshing) {
      setRefreshing(true);
      void Promise.resolve(onRefresh()).finally(() => setRefreshing(false));
    }
  }, [pull, refreshing, onRefresh]);

  const indicator = refreshing ? 44 : pull;
  return (
    <div
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      style={{ overscrollBehaviorY: "contain" }}
    >
      <div
        aria-hidden={!refreshing}
        role={refreshing ? "status" : undefined}
        aria-label={refreshing ? "Atualizando" : undefined}
        className="flex items-center justify-center overflow-hidden text-xs text-[var(--text-muted)]"
        style={{ height: indicator, transition: pull === 0 ? "height 200ms ease" : undefined }}
      >
        {indicator > 8 ? (
          <span className="flex items-center gap-2">
            <span
              aria-hidden
              className={`inline-block ${refreshing ? "plutao-spin" : ""}`}
              style={
                refreshing
                  ? undefined
                  : { transform: `rotate(${Math.min(180, (pull / PULL_REFRESH_THRESHOLD) * 180)}deg)` }
              }
            >
              ↓
            </span>
            {refreshing
              ? "Atualizando…"
              : pull >= PULL_REFRESH_THRESHOLD
                ? "Solte para atualizar"
                : "Puxe para atualizar"}
          </span>
        ) : null}
      </div>
      {children}
    </div>
  );
}

/** Voltar ao topo em lista longa; some perto do topo, acima da orbe. */
export function ScrollToTop() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onScroll = () => setVisible(window.scrollY > 600);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  if (!visible) return null;
  return (
    <button
      type="button"
      aria-label="Voltar ao topo"
      onClick={() => {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
      }}
      className="plutao-press plutao-pop-in fixed bottom-[calc(10.5rem+env(safe-area-inset-bottom))] right-4 z-40 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)]/95 text-base text-[var(--text-primary)] shadow-lg backdrop-blur-md md:bottom-24 md:right-6"
    >
      ↑
    </button>
  );
}

/** Texto de estado que troca com desfoque suave (key = texto). */
export function BlurSwapText({ text, className = "" }: { text: string; className?: string }) {
  return (
    <span key={text} className={`plutao-blur-swap inline-block ${className}`}>
      {text}
    </span>
  );
}

/**
 * Checkbox que se desenha ao marcar. O input real fica acessível
 * (sr-only + peer); a caixa é desenho com o visto animado.
 */
export function DrawCheckbox({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition-colors peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--selo)] ${
          checked
            ? "border-[var(--selo)] bg-[var(--selo)]/15"
            : "border-[var(--border-strong)] bg-[var(--base)]"
        }`}
      >
        {checked ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="plutao-check-draw">
            <path
              d="M5 12.5l4.5 4.5L19 7.5"
              stroke="var(--selo)"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="plutao-check-mark"
            />
          </svg>
        ) : null}
      </span>
      <span className="min-w-0 flex-1 py-0.5">{children}</span>
    </label>
  );
}
