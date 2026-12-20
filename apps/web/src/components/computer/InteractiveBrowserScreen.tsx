"use client";
/* Frames chegam como data URL de screencast — next/image não otimiza data URLs. */
/* eslint-disable @next/next/no-img-element */

/**
 * Tela INTERATIVA do navegador do bot — mesma nas três superfícies:
 *  - celular/app (touch): toque = clique, arrastar = rolar a página,
 *    botão Teclado abre o teclado do aparelho para digitar na página;
 *  - desktop: clique, roda do mouse rola, teclado físico digita
 *    (setas/Enter/Tab…), voltar/avançar/recarregar na barra.
 * Tudo vira input real para o Chromium remoto pela fila serial
 * (uma ação por vez — o servidor recusa ação simultânea).
 * Com o agente no controle a tela é só leitura e diz isso.
 */
import { useCallback, useEffect, useRef } from "react";
import type { ComputerInputPayload, ComputerInputResult } from "@/lib/computer/client";
import {
  browserBackPayload,
  browserForwardPayload,
  browserReloadPayload,
  classifyTouchGesture,
  ComputerInputQueue,
  keyPayloadFor,
  mapPointToViewport,
  mapPointToViewportClamped,
} from "@/lib/computer/browserInput";

type Props = {
  frameSrc: string;
  /** true = você no controle (input liberado). false = agente, só leitura. */
  interactive: boolean;
  height?: number;
  alt: string;
  onInput: (payload: ComputerInputPayload, label?: string) => Promise<ComputerInputResult>;
};

export function InteractiveBrowserScreen({ frameSrc, interactive, height = 340, alt, onInput }: Props) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const keyboardRef = useRef<HTMLInputElement | null>(null);
  const queueRef = useRef<ComputerInputQueue | null>(null);
  const onInputRef = useRef(onInput);
  onInputRef.current = onInput;
  const touchRef = useRef<{ x: number; y: number; at: number; lastX: number; lastY: number } | null>(null);

  if (!queueRef.current) {
    queueRef.current = new ComputerInputQueue(async (payload, label) => {
      const result = await onInputRef.current(payload, label);
      return result.ok;
    });
  }
  const send = useCallback((payload: ComputerInputPayload, label?: string) => {
    void queueRef.current?.enqueue(payload, label);
  }, []);

  const pointFor = useCallback((clientX: number, clientY: number) => {
    const img = imgRef.current;
    if (!img) return null;
    return mapPointToViewport(clientX, clientY, img.getBoundingClientRect());
  }, []);
  // Rolagem usa ponto clampado: faixa preta do letterbox também rola a
  // página do bot, em vez de o gesto morrer/rolar a página do Plutão.
  const scrollPointFor = useCallback((clientX: number, clientY: number) => {
    const img = imgRef.current;
    if (!img) return null;
    return mapPointToViewportClamped(clientX, clientY, img.getBoundingClientRect());
  }, []);

  // Roda do mouse (desktop): listener não-passivo para não rolar a página
  // do Plutão junto com a página do bot.
  useEffect(() => {
    const img = imgRef.current;
    if (!img || !interactive) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const point = scrollPointFor(e.clientX, e.clientY);
      if (!point) return;
      void queueRef.current?.enqueue({
        kind: "scroll",
        x: point.x,
        y: point.y,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
      });
    };
    img.addEventListener("wheel", onWheel, { passive: false });
    return () => img.removeEventListener("wheel", onWheel);
  }, [interactive, scrollPointFor, frameSrc]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (!interactive) return;
    if (e.pointerType === "touch") {
      // Gesto começa mesmo na faixa preta do letterbox: arrastar dali
      // rola a página do bot (ponto clampado no move); tap na faixa não
      // vira clique (ponto estrito null no up).
      // Foco também no toque: sem ele o teclado físico (tablet/desktop
      // touch) nunca digitava na página depois de tocar na tela.
      imgRef.current?.focus({ preventScroll: true });
      touchRef.current = { x: e.clientX, y: e.clientY, at: Date.now(), lastX: e.clientX, lastY: e.clientY };
      return;
    }
    const point = pointFor(e.clientX, e.clientY);
    if (!point) return;
    imgRef.current?.focus();
    send({
      kind: "mouse",
      type: "down",
      x: point.x,
      y: point.y,
      button: e.button === 2 ? "right" : e.button === 1 ? "middle" : "left",
      clickCount: e.detail >= 2 ? 2 : 1,
    });
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!interactive) return;
    if (e.pointerType === "touch") {
      const touch = touchRef.current;
      if (!touch) return;
      const dx = e.clientX - touch.lastX;
      const dy = e.clientY - touch.lastY;
      if (Math.hypot(e.clientX - touch.x, e.clientY - touch.y) > 12) {
        const point = scrollPointFor(e.clientX, e.clientY);
        if (point) {
          send({ kind: "scroll", x: point.x, y: point.y, deltaX: -dx * 2, deltaY: -dy * 2 });
        }
        touch.lastX = e.clientX;
        touch.lastY = e.clientY;
      }
      return;
    }
    if (e.buttons === 0) return; // hover sem botão não precisa ir ao remoto
    const point = pointFor(e.clientX, e.clientY);
    if (point) send({ kind: "mouse", type: "move", x: point.x, y: point.y, button: "left" });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!interactive) return;
    const point = pointFor(e.clientX, e.clientY);
    if (e.pointerType === "touch") {
      const touch = touchRef.current;
      touchRef.current = null;
      if (!touch || !point) return;
      const gesture = classifyTouchGesture({
        dx: e.clientX - touch.x,
        dy: e.clientY - touch.y,
        durationMs: Date.now() - touch.at,
      });
      if (gesture.kind === "tap") {
        send({ kind: "mouse", type: "click", x: point.x, y: point.y, button: "left", clickCount: 1 });
      }
      return;
    }
    if (point) {
      send({
        kind: "mouse",
        type: "up",
        x: point.x,
        y: point.y,
        button: e.button === 2 ? "right" : e.button === 1 ? "middle" : "left",
        clickCount: e.detail >= 2 ? 2 : 1,
      });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!interactive) return;
    const payload = keyPayloadFor(e);
    if (!payload) return;
    e.preventDefault();
    send(payload);
  };

  // Teclado do celular: input real (invisível) recebe o texto e cada
  // caractere vai para a página do bot; apagar/enter viram tecla nomeada.
  const handleVirtualKeyboard = (e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    e.target.value = "";
    if (!interactive || !text) return;
    // Lote único (colar/ditar rápido no celular): um payload só, não um
    // por caractere na fila serial.
    send({ kind: "key", type: "press", text: text.slice(0, 64) });
  };

  const toolbarButton =
    "min-h-11 rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-40 cursor-pointer";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!interactive}
          onClick={() => send(browserBackPayload(), "voltou à página anterior")}
          className={toolbarButton}
          aria-label="Voltar"
        >
          ← Voltar
        </button>
        <button
          type="button"
          disabled={!interactive}
          onClick={() => send(browserForwardPayload(), "avançou à página seguinte")}
          className={toolbarButton}
          aria-label="Avançar"
        >
          Avançar →
        </button>
        <button
          type="button"
          disabled={!interactive}
          onClick={() => send(browserReloadPayload(), "recarregou a página")}
          className={toolbarButton}
          aria-label="Recarregar"
        >
          Recarregar
        </button>
        <button
          type="button"
          disabled={!interactive}
          onClick={() => keyboardRef.current?.focus()}
          className={toolbarButton}
        >
          Teclado
        </button>
        <span className="text-[11px] text-[var(--text-muted)]">
          {interactive
            ? "Toque/clique na tela, arraste ou role para descer, digite com o teclado."
            : "Agente no controle — pause e assuma para interagir você mesmo."}
        </span>
      </div>
      <img
        ref={imgRef}
        src={frameSrc}
        alt={alt}
        tabIndex={interactive ? 0 : -1}
        draggable={false}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => e.preventDefault()}
        className="w-full rounded-lg border border-[var(--border)] bg-black outline-none focus:border-[var(--selo)]"
        style={{
          height,
          objectFit: "contain",
          touchAction: interactive ? "none" : "auto",
          cursor: interactive ? "pointer" : "default",
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
      />
      <input
        ref={keyboardRef}
        type="text"
        aria-label="Digitar na página do navegador do bot"
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="enter"
        onChange={handleVirtualKeyboard}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Backspace") handleKeyDown(e);
        }}
        className="sr-only"
      />
    </div>
  );
}
