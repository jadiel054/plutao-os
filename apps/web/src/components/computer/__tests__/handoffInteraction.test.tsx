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

  it("clique sem controle dá feedback visível, não silêncio (bateria 2026-12-20)", async () => {
    const { inputs, img } = setup(false);
    fireEvent.pointerDown(img, { clientX: 320, clientY: 180, pointerType: "touch" });
    expect(await screen.findByText(/Assuma o controle para interagir/)).toBeTruthy();
    expect(inputs.length).toBe(0);
    // Barra de endereço desabilitada sem controle humano.
    expect((screen.getByLabelText("Endereço do site") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Ir" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("'pause e assuma' só com botão Assumir controle adjacente (restos 347)", () => {
    const onTakeover = vi.fn();
    render(
      <InteractiveBrowserScreen
        frameSrc="data:image/jpeg;base64,/9j/abc"
        interactive={false}
        alt="tela"
        onTakeover={onTakeover}
        onInput={async () => ({ ok: true, pageUrl: null, pageTitle: null, message: null })}
      />
    );
    expect(screen.getByText(/pause e assuma/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("browser-screen-takeover"));
    expect(onTakeover).toHaveBeenCalledTimes(1);
  });

  it("sem onTakeover, tela não manda assumir sem botão ao lado", () => {
    setup(false);
    expect(screen.queryByText(/pause e assuma/)).toBeNull();
    expect(screen.getByText(/somente leitura/)).toBeTruthy();
    expect(screen.queryByTestId("browser-screen-takeover")).toBeNull();
  });

  it("barra de endereço navega com guard: domínio vira https, interno é recusado", async () => {
    const { inputs } = setup();
    const field = screen.getByLabelText("Endereço do site");
    fireEvent.change(field, { target: { value: "kiwify.com.br/produtos" } });
    fireEvent.click(screen.getByRole("button", { name: "Ir" }));
    await waitFor(() => expect(inputs.length).toBe(1));
    expect(inputs[0]?.payload).toEqual({
      kind: "navigate",
      url: "https://kiwify.com.br/produtos",
    });
    expect(inputs[0]?.label).toContain("kiwify.com.br/produtos");

    fireEvent.change(field, { target: { value: "http://127.0.0.1/admin" } });
    fireEvent.click(screen.getByRole("button", { name: "Ir" }));
    expect(await screen.findByText(/Endereço não permitido/)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 30));
    expect(inputs.length).toBe(1);
  });

  it("soltar o mouse fora da imagem ainda entrega o up (clampado)", async () => {
    const { inputs, img } = setup();
    fireEvent.pointerDown(img, { clientX: 320, clientY: 180, pointerType: "mouse", button: 0, pointerId: 7 });
    // Up bem fora do quadro 640×360: antes sumia e o clique morria.
    fireEvent.pointerUp(img, { clientX: 2000, clientY: 900, pointerType: "mouse", button: 0, pointerId: 7 });
    await waitFor(() => expect(inputs.length).toBe(2));
    expect(inputs[0]?.payload).toMatchObject({ kind: "mouse", type: "down", x: 640, y: 360 });
    expect(inputs[1]?.payload).toMatchObject({ kind: "mouse", type: "up", x: 1280, y: 720 });
  });
});

describe("BrowserSessionWorkspace — sem seleção no seletor, balão pergunta", () => {
  it("Devolver controle com selectedContextId=null abre o balão e não devolve o controle", async () => {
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
      const button = await screen.findByText("Devolver controle");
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
