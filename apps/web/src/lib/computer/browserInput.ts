/**
 * Interação humana com o navegador do bot — lógica PURA (client-safe).
 *
 * Causa diagnosticada (2026-12-16): a tela do workspace era só um <img>
 * sem nenhum handler — clique/toque/tecla nunca viravam input para o
 * Chromium remoto, embora a rota de input e o provedor já suportassem
 * mouse/teclado/scroll. Este módulo concentra o mapeamento testável:
 * coordenadas com letterbox, teclas nomeadas/modificadores, gesto de
 * toque (tap × arrastar-para-rolar) e fila serial com coalescência
 * (o servidor recusa ação simultânea — ACTION_INFLIGHT — então rajada
 * de pointermove/wheel precisa virar fila, não 409 em cascata).
 */
import type { ComputerInputPayload } from "./client";

/** Viewport real do Chromium remoto (providers/browserless.ts). */
export const REMOTE_VIEWPORT = { width: 1280, height: 720 } as const;

export type RectLike = { left: number; top: number; width: number; height: number };

/**
 * Mapeia um ponto da tela (clientX/Y) para o viewport remoto respeitando
 * o letterbox do object-fit: contain. Toque na barra preta → null
 * (não inventa clique fora da página).
 */
export function mapPointToViewport(
  clientX: number,
  clientY: number,
  rect: RectLike,
  viewport: { width: number; height: number } = REMOTE_VIEWPORT
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const scale = Math.min(rect.width / viewport.width, rect.height / viewport.height);
  const drawnWidth = viewport.width * scale;
  const drawnHeight = viewport.height * scale;
  const offsetX = rect.left + (rect.width - drawnWidth) / 2;
  const offsetY = rect.top + (rect.height - drawnHeight) / 2;
  const x = (clientX - offsetX) / scale;
  const y = (clientY - offsetY) / scale;
  if (x < 0 || y < 0 || x > viewport.width || y > viewport.height) return null;
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Como mapPointToViewport, mas CLAMPA para a borda do viewport: para
 * ROLAR, tocar/rodar sobre a faixa preta do letterbox precisa rolar a
 * página do bot (antes o ponto era null, o gesto morria e a rolagem
 * parecia ser da página do Plutão). Clique continua usando o mapa
 * estrito — nunca inventa clique fora da página.
 */
export function mapPointToViewportClamped(
  clientX: number,
  clientY: number,
  rect: RectLike,
  viewport: { width: number; height: number } = REMOTE_VIEWPORT
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const scale = Math.min(rect.width / viewport.width, rect.height / viewport.height);
  const drawnWidth = viewport.width * scale;
  const drawnHeight = viewport.height * scale;
  const offsetX = rect.left + (rect.width - drawnWidth) / 2;
  const offsetY = rect.top + (rect.height - drawnHeight) / 2;
  const x = Math.min(viewport.width, Math.max(0, (clientX - offsetX) / scale));
  const y = Math.min(viewport.height, Math.max(0, (clientY - offsetY) / scale));
  return { x: Math.round(x), y: Math.round(y) };
}

/** Bits de modificador do CDP Input.dispatchKeyEvent. */
export const KEY_MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;

export const NAMED_KEYS = new Set([
  "Enter",
  "Escape",
  "Tab",
  "Backspace",
  "Delete",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "F5",
]);

export type KeyEventLike = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
};

/** Converte um evento de teclado (físico ou virtual) em payload de input. */
export function keyPayloadFor(event: KeyEventLike): ComputerInputPayload | null {
  const modifiers =
    (event.altKey ? KEY_MODIFIERS.alt : 0) |
    (event.ctrlKey ? KEY_MODIFIERS.ctrl : 0) |
    (event.metaKey ? KEY_MODIFIERS.meta : 0) |
    (event.shiftKey ? KEY_MODIFIERS.shift : 0);
  if (NAMED_KEYS.has(event.key)) {
    return { kind: "key", type: "press", text: event.key, modifiers: modifiers || undefined };
  }
  if (event.key.length === 1) {
    return { kind: "key", type: "press", text: event.key, modifiers: modifiers || undefined };
  }
  return null;
}

export const browserBackPayload = (): ComputerInputPayload => ({
  kind: "key",
  type: "press",
  text: "ArrowLeft",
  modifiers: KEY_MODIFIERS.alt,
});
export const browserForwardPayload = (): ComputerInputPayload => ({
  kind: "key",
  type: "press",
  text: "ArrowRight",
  modifiers: KEY_MODIFIERS.alt,
});
export const browserReloadPayload = (): ComputerInputPayload => ({
  kind: "key",
  type: "press",
  text: "F5",
});

/**
 * Gesto de toque: tap curto e parado = clique; arrastar = rolar a página
 * (arrastar para cima rola para baixo, como no celular).
 */
export function classifyTouchGesture(input: {
  dx: number;
  dy: number;
  durationMs: number;
}): { kind: "tap" } | { kind: "scroll"; deltaX: number; deltaY: number } {
  const distance = Math.hypot(input.dx, input.dy);
  if (distance < 12 && input.durationMs < 500) return { kind: "tap" };
  return { kind: "scroll", deltaX: -input.dx * 2 || 0, deltaY: -input.dy * 2 || 0 };
}

type QueuedInput = {
  payload: ComputerInputPayload;
  label?: string;
  resolve: (ok: boolean) => void;
};

/**
 * Fila serial de input: uma ação por vez (o servidor tem fencing de ação
 * única). Moves pendentes são substituídos pelo mais recente e scrolls
 * pendentes somam os deltas — clique/tecla/navegação nunca são descartados.
 */
export class ComputerInputQueue {
  private pending: QueuedInput[] = [];
  private running = false;

  constructor(
    private readonly send: (payload: ComputerInputPayload, label?: string) => Promise<boolean>
  ) {}

  enqueue(payload: ComputerInputPayload, label?: string): Promise<boolean> {
    // Texto puro pendente coalesce num lote só: cada caractere era uma
    // requisição HTTP serial completa (lock durável + CDP) — digitar
    // 15 caracteres levava ~40s. Enquanto a 1ª requisição voa, os
    // caracteres seguintes juntam num único payload (limite do servidor).
    if (
      payload.kind === "key" &&
      payload.type === "press" &&
      !payload.modifiers &&
      !NAMED_KEYS.has(payload.text)
    ) {
      const last = this.pending[this.pending.length - 1];
      if (
        last &&
        last.payload.kind === "key" &&
        last.payload.type === "press" &&
        !last.payload.modifiers &&
        !NAMED_KEYS.has(last.payload.text) &&
        last.payload.text.length + payload.text.length <= 64
      ) {
        last.payload = { ...last.payload, text: last.payload.text + payload.text };
        return new Promise<boolean>((resolve) => {
          const prev = last.resolve;
          last.resolve = (ok) => {
            prev(ok);
            resolve(ok);
          };
        });
      }
    }
    if (payload.kind === "mouse" && payload.type === "move") {
      const existing = this.pending.find(
        (q) => q.payload.kind === "mouse" && q.payload.type === "move"
      );
      if (existing) {
        existing.payload = payload;
        return new Promise<boolean>((resolve) => {
          const prev = existing.resolve;
          existing.resolve = (ok) => {
            prev(ok);
            resolve(ok);
          };
        });
      }
    }
    if (payload.kind === "scroll") {
      const existing = this.pending.find((q) => q.payload.kind === "scroll");
      if (existing && existing.payload.kind === "scroll") {
        existing.payload = {
          ...existing.payload,
          x: payload.x,
          y: payload.y,
          deltaX: existing.payload.deltaX + payload.deltaX,
          deltaY: existing.payload.deltaY + payload.deltaY,
        };
        return new Promise<boolean>((resolve) => {
          const prev = existing.resolve;
          existing.resolve = (ok) => {
            prev(ok);
            resolve(ok);
          };
        });
      }
    }
    return new Promise<boolean>((resolve) => {
      this.pending.push({ payload, label, resolve });
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.length > 0) {
        const item = this.pending.shift()!;
        let ok = false;
        try {
          ok = await this.send(item.payload, item.label);
        } catch {
          ok = false;
        }
        item.resolve(ok);
      }
    } finally {
      this.running = false;
    }
  }
}
