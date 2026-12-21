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
import { useCallback, useEffect, useRef, useState } from "react";
import type { ComputerInputPayload, ComputerInputResult } from "@/lib/computer/client";
import { assertPublicHttpUrl } from "@/lib/computer/urlGuard";
import { shortUrlForDisplay } from "@/lib/chat/shortUrl";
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
  /** URL atual da página (barra de endereço); opcional nos chamadores. */
  currentUrl?: string | null;
  /**
   * Assumir o controle (takeover) do chamador. Com ele, o texto
   * "pause e assuma" ganha o botão adjacente; sem ele, a tela só
   * declara leitura — nunca manda assumir sem botão ao lado.
   */
  onTakeover?: () => void;
  onInput: (payload: ComputerInputPayload, label?: string) => Promise<ComputerInputResult>;
};

export function InteractiveBrowserScreen({ frameSrc, interactive, height = 340, alt, currentUrl, onTakeover, onInput }: Props) {
  const [address, setAddress] = useState(currentUrl ?? "");
  const [addressFocused, setAddressFocused] = useState(false);
  // Exibição humanizada (Fatia D): domínio interno e query longa
  // nunca na barra; ao focar para editar, o endereço público real.
  const displayAddress = addressFocused
    ? address
    : /\.internal\b/i.test(address)
      ? "navegador"
      : address
        ? shortUrlForDisplay(address)
        : "";
  const [addressError, setAddressError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const addressFocusedRef = useRef(false);
  // Mouse pressionado (desktop): o up precisa chegar ao remoto mesmo
  // soltando fora da imagem — pointer capture + up clampado garantem.
  const mouseDownRef = useRef<{ button: "left" | "right" | "middle"; clickCount: number } | null>(null);

  useEffect(() => {
    if (!addressFocusedRef.current) setAddress(currentUrl ?? "");
  }, [currentUrl]);
  useEffect(() => {
    if (interactive) setNotice(null);
  }, [interactive]);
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
    if (!interactive) {
      // Clique sem controle não pode ser silêncio (bateria 2026-12-20).
      setNotice("Assuma o controle para interagir com a tela.");
      return;
    }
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
    // Captura o ponteiro: soltar fora da imagem ainda entrega o up
    // aqui (antes down/up separados perdiam o up e o clique morria).
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* captura indisponível: o up clampado abaixo ainda cobre */
    }
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    const clickCount = e.detail >= 2 ? 2 : 1;
    mouseDownRef.current = { button, clickCount };
    send({ kind: "mouse", type: "down", x: point.x, y: point.y, button, clickCount });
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
    // Up garantido: soltou fora da imagem, o up vai clampado na borda
    // em vez de sumir e deixar o botão pressionado no remoto.
    const upPoint = point ?? scrollPointFor(e.clientX, e.clientY);
    const down = mouseDownRef.current;
    mouseDownRef.current = null;
    if (upPoint && down) {
      send({
        kind: "mouse",
        type: "up",
        x: upPoint.x,
        y: upPoint.y,
        button: down.button,
        clickCount: down.clickCount,
      });
    }
  };

  const handlePointerCancel = (e: React.PointerEvent) => {
    touchRef.current = null;
    const down = mouseDownRef.current;
    mouseDownRef.current = null;
    if (!interactive || !down) return;
    const point = scrollPointFor(e.clientX, e.clientY);
    if (point) {
      send({ kind: "mouse", type: "up", x: point.x, y: point.y, button: down.button, clickCount: down.clickCount });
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

  // Barra de endereço: mesmo guard de navegação do agente/humano
  // (urlGuard) antes de virar payload navigate; sem controle humano,
  // campo e Ir ficam desabilitados.
  const submitAddress = () => {
    if (!interactive) return;
    const raw = address.trim();
    if (!raw) return;
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const guarded = assertPublicHttpUrl(candidate);
    if (!guarded.ok) {
      setAddressError(`Endereço não permitido: ${guarded.reason}.`);
      return;
    }
    setAddressError(null);
    setAddress(guarded.url);
    send({ kind: "navigate", url: guarded.url }, `navegou para ${shortUrlForDisplay(guarded.url)}`);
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
            : onTakeover
              ? "Agente no controle — pause e assuma para interagir você mesmo:"
              : "Agente no controle — tela somente leitura."}
        </span>
        {!interactive && onTakeover ? (
          <button
            type="button"
            onClick={onTakeover}
            className="min-h-11 rounded-lg bg-[var(--selo)] px-3 py-2 text-xs font-semibold text-[var(--base)] cursor-pointer"
            data-testid="browser-screen-takeover"
          >
            Assumir controle
          </button>
        ) : null}
      </div>
      <form
        className="flex min-w-0 items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submitAddress();
        }}
      >
        <input
          type="text"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          value={displayAddress}
          disabled={!interactive}
          onChange={(e) => {
            setAddress(e.target.value);
            setAddressError(null);
          }}
          onFocus={() => {
            addressFocusedRef.current = true;
            setAddressFocused(true);
          }}
          onBlur={() => {
            addressFocusedRef.current = false;
            setAddressFocused(false);
          }}
          placeholder="Endereço do site (ex.: kiwify.com.br)"
          aria-label="Endereço do site"
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--base)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--selo)] focus:outline-none disabled:opacity-40"
        />
        <button type="submit" disabled={!interactive || !address.trim()} className={`${toolbarButton} shrink-0`}>
          Ir
        </button>
      </form>
      {addressError ? (
        <p role="alert" className="text-xs text-rose-400">
          {addressError}
        </p>
      ) : null}
      {notice && !interactive ? (
        <p role="status" className="text-xs font-medium text-[var(--selo)]">
          {notice}
        </p>
      ) : null}
      <img
        ref={imgRef}
        src={frameSrc}
        alt={alt}
        tabIndex={interactive ? 0 : -1}
        draggable={false}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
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
        aria-label="Digitar na página do navegador"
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
