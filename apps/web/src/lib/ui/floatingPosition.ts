/**
 * Geometria dos flutuantes arrastáveis (orbe de voz e pílula Buscar).
 *
 * Funções puras, sem DOM: o hook `useDraggableFloating` mede viewport,
 * safe-area e tamanho do elemento e delega TODA a decisão (limiar
 * arrastar×tocar, clamp, encaixe na borda, recolher/reabrir, formato
 * salvo) para cá — é o que os testes exercitam sem navegador.
 *
 * Convenções:
 * - posição = canto superior esquerdo do elemento, em px da viewport;
 * - `insets` = área proibida em cada lado (safe-area + barra inferior no
 *   celular + margem). O clamp nunca deixa o flutuante cobrir a barra
 *   inferior/compositor embaixo nem sair da tela;
 * - recolhido = encolhido e encostado flush na borda esquerda/direita,
 *   mantendo alvo de toque ≥44px inteiro visível (nada fica fora da tela).
 */

export type FloatingPoint = { x: number; y: number };
export type FloatingSize = { width: number; height: number };
export type FloatingInsets = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};
export type FloatingEdge = "left" | "right";

export type StoredFloatingState = {
  /** Posição expandida (canto superior esquerdo). */
  x: number;
  y: number;
  collapsed: boolean;
  /** Borda onde está recolhido (ou a mais próxima, quando expandido). */
  edge: FloatingEdge;
};

/**
 * Limiar arrastar×tocar: abaixo dele o gesto é toque/clique e a ação
 * principal dispara; acima, vira arrastar e o clique é suprimido.
 * Dedo tem jitter maior que mouse, por isso limiares diferentes.
 */
export function dragThresholdFor(pointerType: string | undefined): number {
  return pointerType === "mouse" ? 5 : 10;
}

export function exceedsDragThreshold(
  dx: number,
  dy: number,
  threshold: number
): boolean {
  return Math.hypot(dx, dy) > threshold;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Prende a posição dentro da viewport respeitando os insets. Em telas
 * muito estreitas (320px) ou baixas, se o elemento não couber entre os
 * insets, ele encosta no inset inicial em vez de sumir/cortar pelo outro
 * lado.
 */
export function clampFloatingPosition(
  pos: FloatingPoint,
  size: FloatingSize,
  viewport: FloatingSize,
  insets: FloatingInsets
): FloatingPoint {
  const minX = insets.left;
  const maxX = viewport.width - insets.right - size.width;
  const minY = insets.top;
  const maxY = viewport.height - insets.bottom - size.height;
  return {
    x: clamp(pos.x, minX, maxX),
    y: clamp(pos.y, minY, maxY),
  };
}

export function nearestEdge(
  pos: FloatingPoint,
  size: FloatingSize,
  viewportWidth: number
): FloatingEdge {
  return pos.x + size.width / 2 <= viewportWidth / 2 ? "left" : "right";
}

/**
 * Posição recolhida: encostada flush na borda (só a safe-area separa),
 * mesma altura (clampada). O tamanho recolhido é responsabilidade de
 * quem chama e deve manter ≥44px de alvo.
 */
export function collapsedFloatingPosition(
  pos: FloatingPoint,
  collapsedSize: FloatingSize,
  viewport: FloatingSize,
  insets: FloatingInsets,
  edge: FloatingEdge
): FloatingPoint {
  // Quem chama passa insets laterais = só safe-area (sem margem), para
  // o recolhido encostar de verdade; topo/base seguem com a reserva
  // (barra inferior/compositor) também no estado recolhido.
  const x =
    edge === "left"
      ? insets.left
      : viewport.width - insets.right - collapsedSize.width;
  const { y } = clampFloatingPosition(
    { x, y: pos.y },
    collapsedSize,
    viewport,
    insets
  );
  return { x: Math.max(0, x), y };
}

/**
 * Recolher ao soltar: só quando a pessoa EMPURRA o flutuante contra a
 * borda — a posição bruta (sem clamp) passou do limite permitido por
 * pelo menos `overshoot` px. Soltar perto da borda sem empurrar (ex.:
 * arrastar na vertical ao longo da direita, onde a orbe nasce) NÃO
 * recolhe. Retorna a borda empurrada ou null.
 */
export const COLLAPSE_OVERSHOOT_PX = 24;

export function collapseEdgeOnDrop(
  rawPos: FloatingPoint,
  size: FloatingSize,
  viewport: FloatingSize,
  insets: FloatingInsets,
  overshoot: number = COLLAPSE_OVERSHOOT_PX
): FloatingEdge | null {
  if (rawPos.x <= insets.left - overshoot) return "left";
  if (rawPos.x + size.width >= viewport.width - insets.right + overshoot) {
    return "right";
  }
  return null;
}

/**
 * Ao reabrir, volta para a posição expandida salva (clampada à viewport
 * atual); sem posição salva válida, reabre encostado na borda com a
 * margem normal dos insets.
 */
export function expandedFloatingPosition(
  stored: StoredFloatingState | null,
  currentY: number,
  size: FloatingSize,
  viewport: FloatingSize,
  insets: FloatingInsets,
  edge: FloatingEdge
): FloatingPoint {
  if (stored) {
    return clampFloatingPosition(
      { x: stored.x, y: stored.y },
      size,
      viewport,
      insets
    );
  }
  const x =
    edge === "left"
      ? insets.left
      : viewport.width - insets.right - size.width;
  return clampFloatingPosition({ x, y: currentY }, size, viewport, insets);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Lê o estado salvo; qualquer formato inesperado vira null (padrão). */
export function parseStoredFloatingState(
  raw: string | null
): StoredFloatingState | null {
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Partial<StoredFloatingState>;
    if (!isFiniteNumber(data.x) || !isFiniteNumber(data.y)) return null;
    return {
      x: data.x,
      y: data.y,
      collapsed: data.collapsed === true,
      edge: data.edge === "left" ? "left" : "right",
    };
  } catch {
    return null;
  }
}

export function serializeFloatingState(state: StoredFloatingState): string {
  return JSON.stringify(state);
}
