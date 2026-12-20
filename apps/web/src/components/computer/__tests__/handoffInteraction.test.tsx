// @vitest-environment jsdom
/**
 * Balão do handoff sem contexto + tela interativa encaminhando
 * toque/clique/tecla/voltar ao Chromium remoto (2026-12-16).
 */
import { describe, expect, it, vi } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AgentHandoffBalloon } from "../AgentHandoffBalloon";
import { InteractiveBrowserScreen } from "../InteractiveBrowserScreen";
import { BrowserSessionWorkspace } from "../BrowserSessionWorkspace";
import type { ComputerInputPayload } from "@/lib/computer/client";

describe("AgentHandoffBalloon — sem contexto, pergunta", () => {
  it("pergunta o que fazer e entrega o pedido ao enviar", () => {
    const onSubmit = vi.fn();
    render(<AgentHandoffBalloon open busy={false} onSubmit={onSubmit} onCancel={() => {}} />);
    expect(screen.getByText(/O que você quer que eu faça/)).toBeTruthy();
    const box = screen.getByPlaceholderText(/pesquise o preço/i);
    fireEvent.change(box, { target: { value: "abra o site e compare preços" } });
    fireEvent.click(screen.getByText(/Passar ao agente e executar/));
    expect(onSubmit).toHaveBeenCalledWith("abra o site e compare preços");
  });

  it("fechado não renderiza nada", () => {
    const { container } = render(
      <AgentHandoffBalloon open={false} busy={false} onSubmit={() => {}} onCancel={() => {}} />
    );
    expect(container.textContent).toBe("");
  });
});

describe("InteractiveBrowserScreen — input chega ao navegador do bot", () => {
  function setup(interactive = true) {
    const inputs: Array<{ payload: ComputerInputPayload; label?: string }> = [];
    const onInput = vi.fn(async (payload: ComputerInputPayload, label?: string) => {
      inputs.push({ payload, label });
      return { ok: true, pageUrl: null, pageTitle: null, message: null };
    });
    render(
      <InteractiveBrowserScreen
        frameSrc="data:image/jpeg;base64,/9j/abc"
        interactive={interactive}
        alt="tela"
        onInput={onInput}
      />
    );
    const img = screen.getByAltText("tela") as HTMLImageElement;
    img.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    return { inputs, img };
  }

  it("clique do mouse vira mouse down/up nas coordenadas do viewport", async () => {
    const { inputs, img } = setup();
    fireEvent.pointerDown(img, { clientX: 320, clientY: 180, pointerType: "mouse", button: 0 });
    fireEvent.pointerUp(img, { clientX: 320, clientY: 180, pointerType: "mouse", button: 0 });
    await waitFor(() => expect(inputs.length).toBe(2));
    expect(inputs[0]?.payload).toMatchObject({ kind: "mouse", type: "down", x: 640, y: 360 });
    expect(inputs[1]?.payload).toMatchObject({ kind: "mouse", type: "up", x: 640, y: 360 });
  });

  it("toque (tap) vira clique", async () => {
    const { inputs, img } = setup();
    fireEvent.pointerDown(img, { clientX: 320, clientY: 180, pointerType: "touch" });
    fireEvent.pointerUp(img, { clientX: 321, clientY: 181, pointerType: "touch" });
    await waitFor(() => expect(inputs.length).toBe(1));
    expect(inputs[0]?.payload).toMatchObject({ kind: "mouse", type: "click" });
  });

  it("arrastar na faixa preta (letterbox) rola a página do bot", async () => {
    const { inputs, img } = setup();
    // Quadro 640×360 com altura maior: barras em cima/embaixo.
    img.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 640, height: 720, right: 640, bottom: 720, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    fireEvent.pointerDown(img, { clientX: 320, clientY: 60, pointerType: "touch" });
    fireEvent.pointerMove(img, { clientX: 320, clientY: 20, pointerType: "touch" });
    fireEvent.pointerUp(img, { clientX: 320, clientY: 20, pointerType: "touch" });
    await waitFor(() => expect(inputs.length).toBeGreaterThan(0));
    expect(inputs[0]?.payload).toMatchObject({ kind: "scroll", x: 640, y: 0 });
  });

  it("tecla física e botão Voltar são encaminhados", async () => {
    const { inputs, img } = setup();
    fireEvent.keyDown(img, { key: "Enter" });
    fireEvent.click(screen.getByLabelText("Voltar"));
    await waitFor(() => expect(inputs.length).toBe(2));
    expect(inputs[0]?.payload).toMatchObject({ kind: "key", text: "Enter" });
    expect(inputs[1]?.payload).toMatchObject({ kind: "key", text: "ArrowLeft", modifiers: 1 });
    expect(inputs[1]?.label).toContain("voltou");
  });

  it("com o agente no controle, nada é enviado e a tela avisa", async () => {
    const { inputs, img } = setup(false);
    fireEvent.pointerDown(img, { clientX: 320, clientY: 180, pointerType: "mouse", button: 0 });
    expect(screen.getByText(/Agente no controle/)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 30));
    expect(inputs.length).toBe(0);
  });
});

describe("BrowserSessionWorkspace — sem seleção no seletor, balão pergunta", () => {
  it("Passar ao agente com selectedContextId=null abre o balão e não devolve o controle", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string }) => {
        calls.push({ url: String(url), method: init?.method });
        return {
          ok: true,
          json: async () =>
            String(url).includes("/evidence")
              ? { evidences: [] }
              : {
                  session: { sessionId: "s1", status: "ready", leaseExpiresAt: Date.now() + 600_000 },
                  controller: "human",
                },
        };
      })
    );
    vi.stubGlobal(
      "EventSource",
      vi.fn().mockImplementation(function (this: { addEventListener: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }) {
        this.addEventListener = vi.fn();
        this.close = vi.fn();
      })
    );
    try {
      render(
        <BrowserSessionWorkspace
          conversationId="c-vinculada"
          selectedContextId={null}
          onNotify={() => {}}
        />
      );
      const button = await screen.findByText("Passar ao agente");
      fireEvent.click(button);
      expect(await screen.findByText(/O que você quer que eu faça/)).toBeTruthy();
      // Nenhum POST de release: o contexto vinculado não foi reusado.
      expect(calls.some((c) => c.method === "POST")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("BrowserSessionWorkspace — encerrar confirma limpo, um toast só", () => {
  it("status fecha na hora e só avisa Sessão encerrada", async () => {
    const notify = vi.fn();
    const deleteGate: { resolve: (() => void) | null } = { resolve: null };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string }) => {
        if (init?.method === "DELETE") {
          await new Promise<void>((r) => { deleteGate.resolve = r; });
          return { ok: true, status: 200, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () =>
            String(url).includes("/evidence")
              ? { evidences: [] }
              : {
                  session: { sessionId: "s1", status: "ready", leaseExpiresAt: Date.now() + 600_000 },
                  controller: "human",
                },
        };
      })
    );
    vi.stubGlobal(
      "EventSource",
      vi.fn().mockImplementation(function (this: { addEventListener: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }) {
        this.addEventListener = vi.fn();
        this.close = vi.fn();
      })
    );
    try {
      render(<BrowserSessionWorkspace conversationId="c1" onNotify={notify} />);
      fireEvent.click(await screen.findByText("Encerrar sessão"));
      fireEvent.click(await screen.findByText("Confirmar encerramento"));
      // Antes do servidor responder, a tela já não diz "pronta".
      await waitFor(() => expect(screen.queryByText(/pronta · controle/)).toBeNull());
      expect(notify).not.toHaveBeenCalled();
      deleteGate.resolve?.();
      await waitFor(() =>
        expect(notify).toHaveBeenCalledTimes(1)
      );
      expect(notify).toHaveBeenCalledWith("Sessão encerrada", "success", "Navegador");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
