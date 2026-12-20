/**
 * Interação completa + evidência útil (bugs do aparelho, 2026-12-16):
 * mapeamento com letterbox, teclas/voltar, gesto de toque, fila serial
 * sem rajada e evidência com conteúdo (sem vazar texto digitado/token).
 */
import { describe, expect, it, vi } from "vitest";
import {
  browserBackPayload,
  classifyTouchGesture,
  ComputerInputQueue,
  keyPayloadFor,
  mapPointToViewport,
  mapPointToViewportClamped,
} from "../browserInput";
import {
  buildBrowserEvidence,
  describeBrowserAction,
  normalizeBrowserEvidence,
  sanitizeUrlForEvidence,
} from "../browserEvidence";

describe("mapPointToViewport — clique/toque cai onde a página está", () => {
  const rect = { left: 0, top: 0, width: 640, height: 720 }; // barras laterais
  it("centro da área desenhada → centro do viewport 1280×720", () => {
    expect(mapPointToViewport(320, 360, rect)).toEqual({ x: 640, y: 360 });
  });
  it("toque na barra preta → null (não inventa clique)", () => {
    expect(mapPointToViewport(320, 10, rect)).toBeNull();
  });
  it("rolagem na barra preta clampa para a borda (não morre nem rola a página do Plutão)", () => {
    expect(mapPointToViewportClamped(320, 10, rect)).toEqual({ x: 640, y: 0 });
    expect(mapPointToViewportClamped(320, 710, rect)).toEqual({ x: 640, y: 720 });
    expect(mapPointToViewportClamped(320, 360, rect)).toEqual({ x: 640, y: 360 });
  });
  it("celular estreito mapeia proporcional", () => {
    const phone = { left: 0, top: 0, width: 360, height: 340 };
    const point = mapPointToViewport(180, 170, phone);
    expect(point).toEqual({ x: 640, y: 360 });
  });
});

describe("teclado e navegação", () => {
  it("setas/Enter/F5 viram tecla nomeada; caractere vai como texto", () => {
    expect(keyPayloadFor({ key: "ArrowDown" })).toMatchObject({ text: "ArrowDown" });
    expect(keyPayloadFor({ key: "Enter" })).toMatchObject({ text: "Enter" });
    expect(keyPayloadFor({ key: "a" })).toMatchObject({ text: "a" });
    expect(keyPayloadFor({ key: "Shift" })).toBeNull();
  });
  it("voltar = Alt+← com modificador CDP", () => {
    expect(browserBackPayload()).toMatchObject({ text: "ArrowLeft", modifiers: 1 });
  });
  it("Ctrl+R carrega modificador", () => {
    expect(keyPayloadFor({ key: "r", ctrlKey: true })).toMatchObject({ text: "r", modifiers: 2 });
  });
});

describe("gesto de toque", () => {
  it("tap curto e parado = clique; arrastar = rolar", () => {
    expect(classifyTouchGesture({ dx: 2, dy: 3, durationMs: 120 })).toEqual({ kind: "tap" });
    expect(classifyTouchGesture({ dx: 0, dy: -80, durationMs: 300 })).toEqual({
      kind: "scroll",
      deltaX: 0,
      deltaY: 160,
    });
  });
});

describe("ComputerInputQueue — uma ação por vez, sem perder clique/tecla", () => {
  it("serializa, coalesce move/scroll e mantém ordem do resto", async () => {
    const sent: string[] = [];
    let releaseFirst: (() => void) | null = null;
    const send = vi.fn(async (payload: { kind: string; type?: string }) => {
      sent.push(payload.type ?? payload.kind);
      if (sent.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return true;
    });
    const queue = new ComputerInputQueue(send as never);
    const first = queue.enqueue({ kind: "mouse", type: "down", x: 1, y: 1 });
    const move1 = queue.enqueue({ kind: "mouse", type: "move", x: 2, y: 2 });
    const move2 = queue.enqueue({ kind: "mouse", type: "move", x: 3, y: 3 });
    const key = queue.enqueue({ kind: "key", type: "press", text: "Enter" });
    releaseFirst!();
    await Promise.all([first, move1, move2, key]);
    expect(sent).toEqual(["down", "move", "press"]);
    expect(send.mock.calls[1]?.[0]).toMatchObject({ x: 3, y: 3 });
  });
});

describe("ComputerInputQueue — digitação em lote", () => {
  it("caracteres pendentes coalescem num payload só (não 1 requisição/char)", async () => {
    const sent: Array<{ kind: string; text?: string }> = [];
    let releaseFirst: (() => void) | null = null;
    const send = vi.fn(async (payload: { kind: string; text?: string }) => {
      sent.push(payload);
      if (sent.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return true;
    });
    const queue = new ComputerInputQueue(send as never);
    const first = queue.enqueue({ kind: "key", type: "press", text: "P" });
    const rest = [..."lutao OS teste"].map((char) =>
      queue.enqueue({ kind: "key", type: "press", text: char })
    );
    const enter = queue.enqueue({ kind: "key", type: "press", text: "Enter" });
    releaseFirst!();
    await Promise.all([first, ...rest, enter]);
    // 1ª requisição voando + lote único do resto + Enter separado.
    expect(sent.map((p) => p.text)).toEqual(["P", "lutao OS teste", "Enter"]);
  });
});

describe("evidência útil", () => {
  it("guarda página, ações, resultado e resumo — sem query/token", () => {
    const evidence = buildBrowserEvidence({
      url: "https://duckduckgo.com/?q=segredo&token=abc",
      title: "DuckDuckGo",
      controller: "human",
      actions: [
        describeBrowserAction({ kind: "navigate", url: "https://duckduckgo.com/?q=x" }, true, 1),
        describeBrowserAction({ kind: "mouse", type: "click", x: 10, y: 20 }, true, 2),
      ],
      result: "controle passado ao agente",
      thumbnail: "data:image/jpeg;base64,/9j/4AAQ/9k=",
    });
    expect(evidence.url).toBe("https://duckduckgo.com/");
    expect(evidence.summary).toContain("DuckDuckGo");
    expect(evidence.summary).toContain("clicou em (10, 20)");
    expect(evidence.summary).toContain("controle passado ao agente");
    expect(evidence.thumbnail).toContain("data:image/jpeg");
  });

  it("texto digitado nunca entra na evidência (só a contagem)", () => {
    const entry = describeBrowserAction({ kind: "key", type: "press", text: "minha-senha" }, true);
    expect(entry.detail).not.toContain("minha-senha");
    expect(entry.detail).toContain("conteúdo não registrado");
  });

  it("evidência vazia é recusada na normalização do servidor", () => {
    expect(normalizeBrowserEvidence({ at: 1, actions: [] })).toBeNull();
    expect(normalizeBrowserEvidence(null)).toBeNull();
    expect(
      normalizeBrowserEvidence({
        url: "https://exemplo.com/pagina?token=segredo",
        controller: "agent",
        actions: [{ at: 1, kind: "navigate", detail: "abriu https://exemplo.com/pagina", ok: true }],
      })?.url
    ).toBe("https://exemplo.com/pagina");
  });

  it("sanitizeUrlForEvidence rejeita não-http", () => {
    expect(sanitizeUrlForEvidence("javascript:alert(1)")).toBeNull();
    expect(sanitizeUrlForEvidence(null)).toBeNull();
  });
});
