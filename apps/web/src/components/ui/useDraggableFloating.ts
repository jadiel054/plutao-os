"use client";

/**
 * useDraggableFloating — arrastar/recolher dos flutuantes (orbe de voz e
 * pílula Buscar), compartilhado pelas três superfícies:
 *
 * - app/APK (WebView) e navegador mobile: Pointer Events de toque,
 *   `touch-action: none` no botão (arrastar não rola a página), safe-area
 *   medida de verdade e reserva inferior para a barra de navegação —
 *   o flutuante nunca cobre a barra nem o compositor embaixo;
 * - desktop: arrastar com mouse sem conflitar com clique (limiar menor),
 *   teclado no botão focado (setas movem, Home volta ao padrão, End
 *   recolhe) e o botão continua botão (Enter/Espaço = ação principal).
 *
 * Gestos: toque/clique = ação principal; arrastar além do limiar move e
 * suprime o clique; empurrar contra a borda ao soltar, segurar ~550ms ou
 * End recolhe (encolhe e encosta); toque/clique/Enter no recolhido
 * reabre sem disparar a ação. Posição + estado recolhido ficam salvos
 * por aparelho em localStorage e são clampados à viewport atual ao
 * carregar/girar/redimensionar (incl. teclado virtual via visualViewport).
 *
 * A geometria/decisão pura vive em `@/lib/ui/floatingPosition`.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  clampFloatingPosition,
  collapseEdgeOnDrop,
  collapsedFloatingPosition,
  dragThresholdFor,
  exceedsDragThreshold,
  expandedFloatingPosition,
  nearestEdge,
  parseStoredFloatingState,
  serializeFloatingState,
  type FloatingEdge,
  type FloatingInsets,
  type FloatingPoint,
  type FloatingSize,
  type StoredFloatingState,
} from "@/lib/ui/floatingPosition";

export const FLOATING_LONG_PRESS_MS = 550;
const MOBILE_BREAKPOINT_PX = 768;
/** Altura aproximada da barra inferior mobile (MobileNav) + respiro. */
const MOBILE_BOTTOM_RESERVE_PX = 68;
const EDGE_MARGIN_PX = 8;

export type DraggableFloatingOptions = {
  storageKey: string;
  /** Tamanho expandido esperado; o medido no DOM prevalece quando > 0. */
  expandedSize: FloatingSize;
  /** Tamanho recolhido (alvo ≥44px nos dois eixos). */
  collapsedSize: FloatingSize;
  /** Posição padrão atual do flutuante (preserva o desenho de hoje). */
  defaultPosition: (
    viewport: FloatingSize,
    insets: FloatingInsets,
    size: FloatingSize
  ) => FloatingPoint;
  /** Nome curto para os anúncios de leitor de tela ("Orbe de voz"). */
  label: string;
};

type Gesture = {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  origin: FloatingPoint;
  raw: FloatingPoint;
  dragging: boolean;
  longPressed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

function readViewport(): FloatingSize {
  const visualHeight = window.visualViewport?.height;
  return {
    width: window.innerWidth,
    height:
      typeof visualHeight === "number" && visualHeight > 0
        ? Math.min(window.innerHeight, visualHeight)
        : window.innerHeight,
  };
}

/** Safe-area real via sonda: env() não é legível direto do JS. */
function readSafeAreaInsets(): FloatingInsets {
  const zero: FloatingInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  try {
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;visibility:hidden;pointer-events:none;" +
      "padding-top:env(safe-area-inset-top);padding-right:env(safe-area-inset-right);" +
      "padding-bottom:env(safe-area-inset-bottom);padding-left:env(safe-area-inset-left);";
    document.body.appendChild(probe);
    const style = window.getComputedStyle(probe);
    const read = (value: string) => {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    };
    const insets = {
      top: read(style.paddingTop),
      right: read(style.paddingRight),
      bottom: read(style.paddingBottom),
      left: read(style.paddingLeft),
    };
    probe.remove();
    return insets;
  } catch {
    return zero;
  }
}

/**
 * Insets do estado expandido: margem + safe-area, e no celular a reserva
 * da barra inferior (nada de cobrir barra/compositor). No desktop não há
 * barra inferior — só margem + safe-area.
 */
export function floatingInsets(
  viewport: FloatingSize,
  safe: FloatingInsets
): FloatingInsets {
  const mobile = viewport.width < MOBILE_BREAKPOINT_PX;
  return {
    top: safe.top + EDGE_MARGIN_PX,
    right: safe.right + EDGE_MARGIN_PX,
    bottom: mobile
      ? safe.bottom + MOBILE_BOTTOM_RESERVE_PX
      : safe.bottom + EDGE_MARGIN_PX,
    left: safe.left + EDGE_MARGIN_PX,
  };
}

/** Insets do recolhido: laterais flush (só safe-area), resto igual. */
function collapsedInsets(
  viewport: FloatingSize,
  safe: FloatingInsets
): FloatingInsets {
  return { ...floatingInsets(viewport, safe), left: safe.left, right: safe.right };
}

export function useDraggableFloating(options: DraggableFloatingOptions) {
  const { storageKey, collapsedSize, label } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const elementRef = useRef<HTMLElement | null>(null);
  const [position, setPosition] = useState<FloatingPoint | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [edge, setEdge] = useState<FloatingEdge>("right");
  const [dragging, setDragging] = useState(false);
  const [pressing, setPressing] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const positionRef = useRef<FloatingPoint | null>(null);
  const expandedPosRef = useRef<FloatingPoint | null>(null);
  const expandedSizeRef = useRef<FloatingSize>(options.expandedSize);
  const collapsedRef = useRef(false);
  const edgeRef = useRef<FloatingEdge>("right");
  const pristineRef = useRef(true);
  const gestureRef = useRef<Gesture | null>(null);
  const safeInsetsRef = useRef<FloatingInsets | null>(null);

  // Safe-area cacheada: a sonda no DOM só roda na montagem e ao
  // redimensionar/girar — nunca a cada pointermove do arrastar.
  const readSafe = useCallback((): FloatingInsets => {
    if (!safeInsetsRef.current) {
      safeInsetsRef.current = readSafeAreaInsets();
    }
    return safeInsetsRef.current;
  }, []);
  const suppressClickAtRef = useRef(0);

  const applyPosition = useCallback((next: FloatingPoint) => {
    positionRef.current = next;
    setPosition(next);
  }, []);

  const persist = useCallback(
    (state: StoredFloatingState) => {
      try {
        window.localStorage.setItem(storageKey, serializeFloatingState(state));
      } catch {
        /* armazenamento indisponível (modo privado/cota): segue sem salvar */
      }
    },
    [storageKey]
  );

  const measureExpandedSize = useCallback((): FloatingSize => {
    const element = elementRef.current;
    if (element && !collapsedRef.current) {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      if (width > 0 && height > 0) {
        expandedSizeRef.current = { width, height };
      }
    }
    return expandedSizeRef.current;
  }, []);

  const dockPosition = useCallback(
    (from: FloatingPoint, toEdge: FloatingEdge): FloatingPoint => {
      const viewport = readViewport();
      const safe = readSafe();
      return collapsedFloatingPosition(
        from,
        collapsedSize,
        viewport,
        collapsedInsets(viewport, safe),
        toEdge
      );
    },
    [collapsedSize, readSafe]
  );

  const collapse = useCallback(
    (toEdge?: FloatingEdge) => {
      const current = positionRef.current;
      if (!current || collapsedRef.current) return;
      const viewport = readViewport();
      const size = measureExpandedSize();
      const targetEdge = toEdge ?? nearestEdge(current, size, viewport.width);
      expandedPosRef.current = current;
      collapsedRef.current = true;
      edgeRef.current = targetEdge;
      setCollapsed(true);
      setEdge(targetEdge);
      applyPosition(dockPosition(current, targetEdge));
      pristineRef.current = false;
      persist({
        x: current.x,
        y: current.y,
        collapsed: true,
        edge: targetEdge,
      });
      setAnnouncement(
        `${label} recolhido na borda ${targetEdge === "left" ? "esquerda" : "direita"}. Toque para reabrir.`
      );
    },
    [applyPosition, dockPosition, label, measureExpandedSize, persist]
  );

  const expand = useCallback(() => {
    if (!collapsedRef.current) return;
    const viewport = readViewport();
    const safe = readSafe();
    const size = expandedSizeRef.current;
    const stored: StoredFloatingState | null = expandedPosRef.current
      ? {
          x: expandedPosRef.current.x,
          y: expandedPosRef.current.y,
          collapsed: false,
          edge: edgeRef.current,
        }
      : null;
    const next = expandedFloatingPosition(
      stored,
      positionRef.current?.y ?? 0,
      size,
      viewport,
      floatingInsets(viewport, safe),
      edgeRef.current
    );
    collapsedRef.current = false;
    setCollapsed(false);
    expandedPosRef.current = next;
    applyPosition(next);
    pristineRef.current = false;
    persist({ x: next.x, y: next.y, collapsed: false, edge: edgeRef.current });
    setAnnouncement(`${label} reaberto.`);
  }, [applyPosition, label, persist, readSafe]);

  const resetPosition = useCallback(() => {
    const viewport = readViewport();
    const safe = readSafe();
    const size = expandedSizeRef.current;
    const next = clampFloatingPosition(
      optionsRef.current.defaultPosition(
        viewport,
        floatingInsets(viewport, safe),
        size
      ),
      size,
      viewport,
      floatingInsets(viewport, safe)
    );
    collapsedRef.current = false;
    setCollapsed(false);
    expandedPosRef.current = next;
    applyPosition(next);
    pristineRef.current = true;
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      /* idem persist */
    }
    setAnnouncement(`${label} voltou à posição padrão.`);
  }, [applyPosition, label, readSafe, storageKey]);

  // Montagem: restaura o salvo neste aparelho (clampado) ou o padrão.
  useEffect(() => {
    const viewport = readViewport();
    const safe = readSafe();
    const insets = floatingInsets(viewport, safe);
    let stored: StoredFloatingState | null = null;
    try {
      stored = parseStoredFloatingState(
        window.localStorage.getItem(storageKey)
      );
    } catch {
      stored = null;
    }
    if (stored) {
      const size = expandedSizeRef.current;
      const expandedPos = clampFloatingPosition(
        { x: stored.x, y: stored.y },
        size,
        viewport,
        insets
      );
      expandedPosRef.current = expandedPos;
      collapsedRef.current = stored.collapsed;
      edgeRef.current = stored.edge;
      setCollapsed(stored.collapsed);
      setEdge(stored.edge);
      pristineRef.current = false;
      applyPosition(
        stored.collapsed
          ? collapsedFloatingPosition(
              expandedPos,
              collapsedSize,
              viewport,
              collapsedInsets(viewport, safe),
              stored.edge
            )
          : expandedPos
      );
    } else {
      const size = expandedSizeRef.current;
      const next = clampFloatingPosition(
        optionsRef.current.defaultPosition(viewport, insets, size),
        size,
        viewport,
        insets
      );
      expandedPosRef.current = next;
      edgeRef.current = nearestEdge(next, size, viewport.width);
      setEdge(edgeRef.current);
      pristineRef.current = true;
      applyPosition(next);
    }
    // Só na montagem: storageKey/tamanhos são estáveis por flutuante.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mede o tamanho expandido real (a pílula Buscar varia com a fonte).
  useEffect(() => {
    if (position && !collapsed) measureExpandedSize();
  }, [position, collapsed, measureExpandedSize]);

  // Girar/redimensionar/teclado virtual: padrão acompanha o desenho;
  // posição escolhida é clampada; recolhido re-encosta na mesma borda.
  useEffect(() => {
    function onResize() {
      safeInsetsRef.current = null;
      const current = positionRef.current;
      if (!current) return;
      const viewport = readViewport();
      const safe = readSafe();
      const insets = floatingInsets(viewport, safe);
      if (pristineRef.current && !collapsedRef.current) {
        const size = expandedSizeRef.current;
        const next = clampFloatingPosition(
          optionsRef.current.defaultPosition(viewport, insets, size),
          size,
          viewport,
          insets
        );
        expandedPosRef.current = next;
        applyPosition(next);
        return;
      }
      if (collapsedRef.current) {
        applyPosition(
          collapsedFloatingPosition(
            current,
            collapsedSize,
            viewport,
            collapsedInsets(viewport, safe),
            edgeRef.current
          )
        );
        return;
      }
      const next = clampFloatingPosition(
        current,
        expandedSizeRef.current,
        viewport,
        insets
      );
      expandedPosRef.current = next;
      applyPosition(next);
    }
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, [applyPosition, collapsedSize, readSafe]);

  const endGesture = useCallback(() => {
    const gesture = gestureRef.current;
    if (gesture?.timer) clearTimeout(gesture.timer);
    gestureRef.current = null;
    setDragging(false);
    setPressing(false);
  }, []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (gestureRef.current) return;
      if (event.pointerType === "mouse" && event.button > 0) return;
      const current = positionRef.current;
      if (!current) return;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        /* captura indisponível: move/up no próprio botão ainda funcionam */
      }
      const gesture: Gesture = {
        pointerId: event.pointerId,
        pointerType: event.pointerType || "touch",
        startX: event.clientX,
        startY: event.clientY,
        origin: current,
        raw: current,
        dragging: false,
        longPressed: false,
        timer: null,
      };
      gestureRef.current = gesture;
      setPressing(true);
      if (!collapsedRef.current) {
        gesture.timer = setTimeout(() => {
          if (gestureRef.current !== gesture || gesture.dragging) return;
          gesture.longPressed = true;
          suppressClickAtRef.current = Date.now();
          setPressing(false);
          collapse();
        }, FLOATING_LONG_PRESS_MS);
      }
    },
    [collapse]
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (gesture.longPressed) return;
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      if (!gesture.dragging) {
        if (
          !exceedsDragThreshold(dx, dy, dragThresholdFor(gesture.pointerType))
        ) {
          return;
        }
        gesture.dragging = true;
        if (gesture.timer) clearTimeout(gesture.timer);
        setPressing(false);
        setDragging(true);
      }
      const raw = {
        x: gesture.origin.x + dx,
        y: gesture.origin.y + dy,
      };
      gesture.raw = raw;
      const viewport = readViewport();
      const safe = readSafe();
      if (collapsedRef.current) {
        // Recolhido arrastando: desliza pela borda; troca de lado ao
        // soltar se passar do meio. Reabrir é o toque.
        const dockEdge = nearestEdge(raw, collapsedSize, viewport.width);
        applyPosition(
          collapsedFloatingPosition(
            raw,
            collapsedSize,
            viewport,
            collapsedInsets(viewport, safe),
            dockEdge
          )
        );
      } else {
        applyPosition(
          clampFloatingPosition(
            raw,
            expandedSizeRef.current,
            viewport,
            floatingInsets(viewport, safe)
          )
        );
      }
    },
    [applyPosition, collapsedSize, readSafe]
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const wasDragging = gesture.dragging;
      const wasLongPress = gesture.longPressed;
      const raw = gesture.raw;
      endGesture();
      if (wasLongPress) {
        suppressClickAtRef.current = Date.now();
        return;
      }
      if (!wasDragging) {
        // Toque/clique curto: recolhido reabre (sem ação principal);
        // expandido deixa o clique disparar a ação.
        if (collapsedRef.current) {
          suppressClickAtRef.current = Date.now();
          expand();
        }
        return;
      }
      suppressClickAtRef.current = Date.now();
      pristineRef.current = false;
      const viewport = readViewport();
      const safe = readSafe();
      if (collapsedRef.current) {
        const dockEdge = nearestEdge(raw, collapsedSize, viewport.width);
        const docked = collapsedFloatingPosition(
          raw,
          collapsedSize,
          viewport,
          collapsedInsets(viewport, safe),
          dockEdge
        );
        edgeRef.current = dockEdge;
        setEdge(dockEdge);
        applyPosition(docked);
        const restore = expandedPosRef.current ?? docked;
        expandedPosRef.current = { x: restore.x, y: docked.y };
        persist({
          x: expandedPosRef.current.x,
          y: expandedPosRef.current.y,
          collapsed: true,
          edge: dockEdge,
        });
        return;
      }
      const size = measureExpandedSize();
      const insets = floatingInsets(viewport, safe);
      const clamped = clampFloatingPosition(raw, size, viewport, insets);
      const dropEdge = collapseEdgeOnDrop(raw, size, viewport, insets);
      if (dropEdge) {
        expandedPosRef.current = clamped;
        applyPosition(clamped);
        collapse(dropEdge);
        return;
      }
      expandedPosRef.current = clamped;
      edgeRef.current = nearestEdge(clamped, size, viewport.width);
      setEdge(edgeRef.current);
      applyPosition(clamped);
      persist({
        x: clamped.x,
        y: clamped.y,
        collapsed: false,
        edge: edgeRef.current,
      });
      setAnnouncement(`${label} movido. Posição salva neste aparelho.`);
    },
    [
      applyPosition,
      collapse,
      collapsedSize,
      endGesture,
      expand,
      label,
      measureExpandedSize,
      persist,
      readSafe,
    ]
  );

  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const wasDragging = gesture.dragging;
      endGesture();
      if (wasDragging && !collapsedRef.current && positionRef.current) {
        // Cancelado no meio (ex.: gesto do sistema): fica onde está,
        // sem recolher, e salva a posição clampada atual.
        suppressClickAtRef.current = Date.now();
        pristineRef.current = false;
        expandedPosRef.current = positionRef.current;
        persist({
          x: positionRef.current.x,
          y: positionRef.current.y,
          collapsed: false,
          edge: edgeRef.current,
        });
      }
    },
    [endGesture, persist]
  );

  /**
   * Clique do botão: suprime o clique que segue um arrastar/segurar/
   * toque-reabrir; recolhido reabre (também via Enter/Espaço, cujo
   * clique tem detail 0 e nunca é suprimido); expandido = ação principal.
   */
  const handleClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>, primary: () => void) => {
      if (
        event.detail > 0 &&
        Date.now() - suppressClickAtRef.current < 600
      ) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickAtRef.current = 0;
        return;
      }
      if (collapsedRef.current) {
        expand();
        return;
      }
      primary();
    },
    [expand]
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const step = event.shiftKey ? 48 : 16;
      const current = positionRef.current;
      if (!current) return;
      const viewport = readViewport();
      const safe = readSafe();
      const insets = floatingInsets(viewport, safe);
      switch (event.key) {
        case "Home":
          event.preventDefault();
          resetPosition();
          return;
        case "End":
          event.preventDefault();
          collapse();
          return;
        case "ArrowUp":
        case "ArrowDown":
        case "ArrowLeft":
        case "ArrowRight": {
          event.preventDefault();
          const dx =
            event.key === "ArrowLeft"
              ? -step
              : event.key === "ArrowRight"
                ? step
                : 0;
          const dy =
            event.key === "ArrowUp"
              ? -step
              : event.key === "ArrowDown"
                ? step
                : 0;
          pristineRef.current = false;
          if (collapsedRef.current) {
            const targetEdge: FloatingEdge =
              event.key === "ArrowLeft"
                ? "left"
                : event.key === "ArrowRight"
                  ? "right"
                  : edgeRef.current;
            const docked = collapsedFloatingPosition(
              { x: current.x, y: current.y + dy },
              collapsedSize,
              viewport,
              collapsedInsets(viewport, safe),
              targetEdge
            );
            edgeRef.current = targetEdge;
            setEdge(targetEdge);
            applyPosition(docked);
            const restore = expandedPosRef.current ?? docked;
            expandedPosRef.current = { x: restore.x, y: docked.y };
            persist({
              x: expandedPosRef.current.x,
              y: expandedPosRef.current.y,
              collapsed: true,
              edge: targetEdge,
            });
            return;
          }
          const next = clampFloatingPosition(
            { x: current.x + dx, y: current.y + dy },
            measureExpandedSize(),
            viewport,
            insets
          );
          expandedPosRef.current = next;
          edgeRef.current = nearestEdge(
            next,
            expandedSizeRef.current,
            viewport.width
          );
          setEdge(edgeRef.current);
          applyPosition(next);
          persist({
            x: next.x,
            y: next.y,
            collapsed: false,
            edge: edgeRef.current,
          });
          setAnnouncement(`${label} movido com o teclado.`);
          return;
        }
        default:
          return;
      }
    },
    [
      applyPosition,
      collapse,
      collapsedSize,
      label,
      measureExpandedSize,
      persist,
      readSafe,
      resetPosition,
    ]
  );

  const onContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      // Segurar para recolher não pode abrir o menu do sistema/WebView.
      event.preventDefault();
    },
    []
  );

  const style: CSSProperties | undefined = position
    ? { left: position.x, top: position.y }
    : undefined;

  return {
    elementRef,
    position,
    collapsed,
    edge,
    dragging,
    pressing,
    announcement,
    style,
    collapse,
    expand,
    resetPosition,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onKeyDown,
      onContextMenu,
    },
    handleClick,
  };
}
