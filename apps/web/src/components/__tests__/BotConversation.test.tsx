// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BotConversation, humanizeAssistantContent } from "@/components/chat/BotConversation";

(globalThis as unknown as { React: typeof React }).React = React;

vi.mock("@/components/SecureCredentialCard", () => ({
  SecureCredentialCard: () => null,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BotConversation (Sala do Bot)", () => {
  it("humaniza ACTION_OK e nunca mostra JSON cru", () => {
    const out = humanizeAssistantContent(
      JSON.stringify({ status: "ACTION_OK", pageUrl: "https://kiwify.com.br/", pageTitle: "Kiwify" })
    );
    expect(out).toContain("Kiwify");
    expect(out).not.toContain("ACTION_OK");
    expect(out).not.toContain("{");
  });

  it("humanização encurta URL longa (host+caminho, sem token)", () => {
    const out = humanizeAssistantContent(
      JSON.stringify({
        status: "ACTION_OK",
        pageTitle: "Produtos",
        pageUrl: "https://dashboard.kiwify.com.br/produtos?token=segredo123",
      })
    );
    expect(out).toContain("dashboard.kiwify.com.br/produtos");
    expect(out).not.toContain("segredo123");
    expect(out).not.toContain("https://");
  });

  it("resolve a conversa do bot, carrega histórico e envia com botId", async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        calls.push({ url: String(url), body: init?.body });
        if (String(url).includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (String(url).includes("/messages")) {
          return {
            ok: true,
            json: async () => ({
              messages: [
                { id: "m1", role: "assistant", content: '{"status":"ACTION_OK","pageTitle":"Kiwify","pageUrl":"https://kiwify.com.br/"}' },
              ],
            }),
          };
        }
        return {
          ok: true,
          headers: { get: () => "application/json" },
          json: async () => ({
            message: { content: "Li a tela e encontrei produtos." },
            conversationId: "conv-1",
          }),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    expect(await screen.findByText(/Abri Kiwify/)).toBeTruthy();
    expect(screen.queryByText(/ACTION_OK/)).toBeNull();

    fireEvent.change(screen.getByLabelText("Mensagem para Bot Loja"), {
      target: { value: "continue sozinho" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByText("Li a tela e encontrei produtos.")).toBeTruthy();
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.url === "/api/chat" && c.body?.includes('"botId":"bot-1"') && c.body?.includes('"conversationId":"conv-1"')
        )
      ).toBe(true)
    );
  });
});

describe("BotConversation — raciocínio vivo, fila e stop", () => {
  it("stream SSE mostra timeline, enfileira durante execução e tem Parar", async () => {
    const releaseRef: { current: (() => void) | null } = { current: null };
    const encoder = new TextEncoder();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (String(url).includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: reasoning_step\ndata: {"text":"Abrindo a Kiwify e lendo a tela…"}\n\n'
              )
            );
            releaseRef.current = () => {
              controller.enqueue(
                encoder.encode(
                  'event: done\ndata: {"full":"Parei no login, card seguro na conversa.","conversationId":"conv-1","loopState":"esperando_login"}\n\n'
                )
              );
              controller.close();
            };
          },
        });
        return {
          ok: true,
          headers: { get: () => "text/event-stream" },
          body: stream,
          json: async () => ({}),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "abra a Kiwify e faça login" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));

    // Timeline viva + stop visível durante a execução.
    expect((await screen.findAllByText("Abrindo a Kiwify e lendo a tela…")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Parar" })).toBeTruthy();

    // Compositor aceita mensagem durante a execução (fila visível).
    fireEvent.change(input, { target: { value: "depois liste os produtos" } });
    fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
    expect(await screen.findByText(/na fila: depois liste os produtos/)).toBeTruthy();

    releaseRef.current?.();
    expect(
      await screen.findByText("Parei no login, card seguro na conversa.")
    ).toBeTruthy();
  });

  it("textarea min-w-0 (Enfileirar não sai da tela) e fila despacha na conversa de origem", async () => {
    const chatBodies: string[] = [];
    const releaseRef: { current: (() => void) | null } = { current: null };
    const encoder = new TextEncoder();
    let chatCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (String(url).includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-origem" } }) };
        }
        if (String(url).includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        chatCalls += 1;
        chatBodies.push(init?.body ?? "");
        if (chatCalls === 1) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              releaseRef.current = () => {
                // Turno termina "trocando" a conversa ativa: o item da
                // fila NÃO pode seguir a troca.
                controller.enqueue(
                  encoder.encode(
                    'event: done\ndata: {"full":"turno 1 pronto","conversationId":"conv-trocada"}\n\n'
                  )
                );
                controller.close();
              };
            },
          });
          return {
            ok: true,
            headers: { get: (): string => "text/event-stream" },
            body: stream,
            json: async () => ({}),
          };
        }
        return {
          ok: true,
          headers: { get: (): string => "application/json" },
          json: async () => ({
            message: { content: "turno da fila pronto" },
            conversationId: "conv-origem",
          }),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    expect(input.className).toContain("min-w-0");
    fireEvent.change(input, { target: { value: "primeira tarefa" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("button", { name: "Parar" })).toBeTruthy();
    expect(input.getAttribute("placeholder")).toContain("Enfileirar");

    fireEvent.change(input, { target: { value: "segunda tarefa" } });
    fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
    expect(await screen.findByText(/na fila: segunda tarefa/)).toBeTruthy();

    releaseRef.current?.();
    expect(await screen.findByText("turno da fila pronto")).toBeTruthy();
    await waitFor(() => expect(chatBodies).toHaveLength(2));
    expect(chatBodies[1]).toContain('"conversationId":"conv-origem"');
    expect(chatBodies[1]).not.toContain("conv-trocada");
  });
});
