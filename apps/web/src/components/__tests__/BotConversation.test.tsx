// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BotConversation, humanizeAssistantContent } from "@/components/chat/BotConversation";

(globalThis as unknown as { React: typeof React }).React = React;

/** Resposta padrão da fila/stop do servidor (Fatia E) para os mocks. */
function queueMockResponse(url: string, init?: { method?: string; body?: string }) {
  if (url.includes("/api/gates")) {
    return { ok: true, json: async () => ({ gates: [] }) };
  }
  if (url.includes("/api/chat/queue/claim")) {
    return { ok: true, json: async () => ({ claimed: true, item: null }) };
  }
  if (url.includes("/api/chat/queue")) {
    if (init?.method === "POST") {
      const body = JSON.parse(init.body ?? "{}") as { text?: string; mode?: string };
      return {
        ok: true,
        json: async () => ({
          item: { id: "srv-1", text: body.text ?? "", mode: body.mode ?? "queue" },
          runId: "run-1",
        }),
      };
    }
    if (init?.method === "DELETE") {
      return { ok: true, json: async () => ({ discarded: true }) };
    }
    return { ok: true, json: async () => ({ items: [] }) };
  }
  if (url.includes("/api/chat/stop")) {
    return { ok: true, json: async () => ({ stopped: true, status: "stopped" }) };
  }
  return null;
}

vi.mock("@/components/SecureCredentialCard", () => ({
  SecureCredentialCard: () => <div data-testid="secure-card-stub" />,
}));

vi.mock("@/components/ComputerInterventionCard", () => ({
  ComputerInterventionCard: () => <div data-testid="intervention-card-stub" />,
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
    expect(out).toContain("Kiwify/produtos");
    expect(out).not.toContain("dashboard");
    expect(out).not.toContain("segredo123");
    expect(out).not.toContain("https://");
  });

  it("resolve a conversa do bot, carrega histórico e envia com botId", async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        calls.push({ url: String(url), body: init?.body });
        const queueResponse = queueMockResponse(String(url), init);
        if (queueResponse) return queueResponse;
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
    // Assumir presente na sala, ao lado do card seguro (restos 347).
    expect(screen.getByTestId("secure-card-stub")).toBeTruthy();
    expect(screen.getByTestId("intervention-card-stub")).toBeTruthy();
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
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const queueResponse = queueMockResponse(String(url), init);
        if (queueResponse) return queueResponse;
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
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const queueResponse = queueMockResponse(String(url), init);
        if (queueResponse) return queueResponse;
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

describe("BotConversation — fila do servidor, steer, stop e vazio (Fatia E)", () => {
  function controlledChat() {
    const encoder = new TextEncoder();
    const releaseRef: { current: (() => void) | null } = { current: null };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        releaseRef.current = (full = "turno pronto") => {
          controller.enqueue(
            encoder.encode(
              `event: done\ndata: ${JSON.stringify({ full, conversationId: "conv-1" })}\n\n`
            )
          );
          controller.close();
        };
      },
    });
    return { stream, releaseRef };
  }

  it("fila do servidor volta no reload e despacha com claim antes do chat", async () => {
    const order: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const u = String(url);
        if (u.includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        if (u.includes("/api/gates")) {
          return { ok: true, json: async () => ({ gates: [] }) };
        }
        if (u.includes("/api/chat/queue/claim")) {
          order.push("claim");
          return { ok: true, json: async () => ({ claimed: true, item: null }) };
        }
        if (u.includes("/api/chat/queue")) {
          return {
            ok: true,
            json: async () => ({
              items: [{ id: "srv-9", text: "pedido que sobreviveu", mode: "queue" }],
            }),
          };
        }
        order.push("chat");
        return {
          ok: true,
          headers: { get: (): string => "application/json" },
          json: async () => ({
            message: { content: "executei o pedido da fila" },
            conversationId: "conv-1",
          }),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    expect(await screen.findByText("executei o pedido da fila")).toBeTruthy();
    expect(order).toEqual(["claim", "chat"]);
  });

  it("enfileirar grava no servidor redigido, descartar apaga no servidor", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const { stream, releaseRef } = controlledChat();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        calls.push({ url: u, method: init?.method, body: init?.body });
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        return {
          ok: true,
          headers: { get: (): string => "text/event-stream" },
          body: stream,
          json: async () => ({}),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "primeira tarefa" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("button", { name: "Parar" })).toBeTruthy();

    fireEvent.change(input, {
      target: { value: "use a chave sk-1234567890abcdefghijklmnop depois" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
    expect(await screen.findByText(/na fila:/)).toBeTruthy();
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.url === "/api/chat/queue" &&
            c.method === "POST" &&
            c.body?.includes('"mode":"queue"') &&
            !c.body.includes("sk-1234567890abcdefghijklmnop")
        )
      ).toBe(true)
    );

    fireEvent.click(screen.getByRole("button", { name: /Descartar/ }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.url === "/api/chat/queue" &&
            c.method === "DELETE" &&
            c.body?.includes('"itemId":"srv-1"')
        )
      ).toBe(true)
    );
    releaseRef.current?.();
  });

  it("enviar agora é steer: POST steer + claim e despacha o item", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const { stream, releaseRef } = controlledChat();
    let chatCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        calls.push({ url: u, method: init?.method, body: init?.body });
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        chatCalls += 1;
        if (chatCalls === 1) {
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
            message: { content: "fiz o urgente primeiro" },
            conversationId: "conv-1",
          }),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "tarefa longa" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("button", { name: "Parar" })).toBeTruthy();

    fireEvent.change(input, { target: { value: "isso é urgente" } });
    fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
    expect(await screen.findByText(/na fila: isso é urgente/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Enviar agora/ }));
    expect(await screen.findByText("fiz o urgente primeiro")).toBeTruthy();
    expect(
      calls.some(
        (c) => c.url === "/api/chat/queue" && c.body?.includes('"mode":"steer"')
      )
    ).toBe(true);
    expect(calls.some((c) => c.url.includes("/api/chat/queue/claim"))).toBe(true);
    releaseRef.current?.();
  });

  it("parar chama /api/chat/stop com botId e nomeia a confirmação", async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const { stream, releaseRef } = controlledChat();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        calls.push({ url: u, body: init?.body });
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        return {
          ok: true,
          headers: { get: (): string => "text/event-stream" },
          body: stream,
          json: async () => ({}),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "abra a loja" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Parar" }));

    expect(await screen.findByText(/Parei a execução no servidor/)).toBeTruthy();
    expect(
      calls.some(
        (c) =>
          c.url === "/api/chat/stop" &&
          c.body?.includes('"conversationId":"conv-1"') &&
          c.body?.includes('"botId":"bot-1"')
      )
    ).toBe(true);
    releaseRef.current?.();
  });

  it("done vazio na sala vira mensagem nomeada, nunca Feito.", async () => {
    const encoder = new TextEncoder();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: done\ndata: {"full":"","conversationId":"conv-1"}\n\n'
              )
            );
            controller.close();
          },
        });
        return {
          ok: true,
          headers: { get: (): string => "text/event-stream" },
          body: stream,
          json: async () => ({}),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "faça algo" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByText(/sem devolver resposta/)).toBeTruthy();
    expect(screen.queryByText("Feito.")).toBeNull();
  });

  it("teto da fila da sala é o mesmo do chat principal", async () => {
    const { stream, releaseRef } = controlledChat();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        return {
          ok: true,
          headers: { get: (): string => "text/event-stream" },
          body: stream,
          json: async () => ({}),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "tarefa longa" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("button", { name: "Parar" })).toBeTruthy();
    for (const text of ["um", "dois", "três"]) {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
    }
    expect(await screen.findByText(/3\/3 · na fila: três/)).toBeTruthy();
    expect(input.getAttribute("placeholder")).toContain("Fila cheia");
    releaseRef.current?.();
  });
});

describe("BotConversation — restos pós-E (redirect/stop/duplicação)", () => {
  function controlledChat2() {
    const encoder = new TextEncoder();
    const releaseRef: { current: ((full?: string) => void) | null } = { current: null };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        releaseRef.current = (full = "turno pronto") => {
          controller.enqueue(
            encoder.encode(
              `event: done\ndata: ${JSON.stringify({ full, conversationId: "conv-1" })}\n\n`
            )
          );
          controller.close();
        };
      },
    });
    return { stream, releaseRef };
  }

  it("Enviar agora com clique duplo despacha a promovida uma vez só e mantém a tarefa", async () => {
    const { stream, releaseRef } = controlledChat2();
    const chatBodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        chatBodies.push(init?.body ?? "");
        if (chatBodies.length === 1) {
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
            message: { content: "fiz o urgente primeiro" },
            conversationId: "conv-1",
          }),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "tarefa longa original" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("button", { name: "Parar" })).toBeTruthy();

    fireEvent.change(input, { target: { value: "isso é urgente" } });
    fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
    expect(await screen.findByText(/na fila: isso é urgente/)).toBeTruthy();

    const sendNowButton = screen.getByRole("button", { name: /Enviar agora/ });
    fireEvent.click(sendNowButton);
    fireEvent.click(sendNowButton);
    expect(await screen.findByText("fiz o urgente primeiro")).toBeTruthy();
    // Uma promovida só; tarefa original continua na conversa/histórico.
    expect(chatBodies).toHaveLength(2);
    expect(screen.getAllByText("isso é urgente")).toHaveLength(1);
    expect(screen.getAllByText("tarefa longa original")).toHaveLength(1);
    expect(chatBodies[1]).toContain("tarefa longa original");
    expect(chatBodies[1]).toContain("isso é urgente");
    releaseRef.current?.();
  });

  it("stop nomeia gate cancelado e segura a fila (não despacha sozinho)", async () => {
    const { stream, releaseRef } = controlledChat2();
    let chatCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        if (u.includes("/api/chat/stop")) {
          return {
            ok: true,
            json: async () => ({
              stopped: true,
              status: "stopped",
              gateCancelledKind: "login_password",
            }),
          };
        }
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/computer")) {
          return { ok: true, json: async () => ({ chat: { id: "conv-1" } }) };
        }
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        chatCalls += 1;
        return {
          ok: true,
          headers: { get: (): string => "text/event-stream" },
          body: stream,
          json: async () => ({}),
        };
      })
    );

    render(<BotConversation botId="bot-1" botName="Bot Loja" embedded />);
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "abra a Kiwify" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("button", { name: "Parar" })).toBeTruthy();
    fireEvent.change(input, { target: { value: "depois liste produtos" } });
    fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
    expect(await screen.findByText(/na fila: depois liste produtos/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Parar" }));
    expect(await screen.findByText(/cancelei a espera de login/)).toBeTruthy();
    expect(screen.getByText(/continuam na fila e não saem sozinhas/)).toBeTruthy();
    releaseRef.current?.();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(chatCalls).toBe(1);
    expect(screen.getByText(/na fila: depois liste produtos/)).toBeTruthy();
  });
});

describe("BotConversation — restos 347 (stop nomeado/latch/origem/fantasma)", () => {
  it("stop exibe aviso gravado uma vez e latch mata o fantasma do poll velho", async () => {
    const encoder = new TextEncoder();
    const releaseRef: { current: (() => void) | null } = { current: null };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        releaseRef.current = () => {
          controller.enqueue(
            encoder.encode(
              'event: done\ndata: {"full":"turno pronto","conversationId":"conv-1"}\n\n'
            )
          );
          controller.close();
        };
      },
    });
    let gateReads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        if (u.includes("/gate")) {
          gateReads += 1;
          // Poll velho continua dizendo running mesmo após o stop:
          // quem segura o fantasma é o latch, não a releitura.
          return {
            ok: true,
            json: async () => ({
              gate: null,
              run: {
                id: "run-1",
                status: "running",
                objective: "ver produtos na Kiwify",
                botId: "bot-1",
                conversationId: "conv-1",
              },
              superseded: null,
              lastGateClosed: null,
              source: "conversation",
              hasStepAfterGateClose: null,
            }),
          };
        }
        if (u.includes("/api/chat/stop")) {
          return {
            ok: true,
            json: async () => ({
              stopped: true,
              runId: "run-1",
              status: "stopped",
              objective: "ver produtos na Kiwify",
              message: "Parei a tarefa «ver produtos na Kiwify».",
              messageId: "msg-stop-1",
              messagePersisted: true,
            }),
          };
        }
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        return {
          ok: true,
          headers: { get: (): string => "text/event-stream" },
          body: stream,
          json: async () => ({}),
        };
      })
    );

    render(
      <BotConversation botId="bot-1" botName="Bot Loja" conversationId="conv-1" embedded />
    );
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    // Run já executando na sala: Parar direto (compositor em Enfileirar).
    fireEvent.click(await screen.findByRole("button", { name: "Parar" }));

    expect(
      await screen.findByText("Parei a tarefa «ver produtos na Kiwify».")
    ).toBeTruthy();
    expect(screen.getAllByText("Parei a tarefa «ver produtos na Kiwify».")).toHaveLength(1);
    // Latch: sem Parar/Enfileirar fantasma, compositor volta a Enviar.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Parar" })).toBeNull()
    );
    expect(screen.getByRole("button", { name: "Enviar" })).toBeTruthy();
    expect(input.getAttribute("placeholder")).not.toContain("Enfileirar");
    // announceGateChanged + refresh: gate relido após o stop.
    await waitFor(() => expect(gateReads).toBeGreaterThan(1));
    releaseRef.current?.();
  });

  it("tarefa do chat principal na sala nomeia a origem no cabeçalho", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        if (u.includes("/gate")) {
          return {
            ok: true,
            json: async () => ({
              gate: {
                id: "g1",
                kind: "login_password",
                platform: "kiwify",
                origin: null,
                accountLabel: null,
                expiresAt: null,
                createdAt: null,
                reason: null,
              },
              run: {
                id: "run-1",
                status: "waiting_user",
                objective: "ver produtos na Kiwify",
                botId: "bot-1",
                conversationId: "conv-principal",
              },
              superseded: null,
              lastGateClosed: null,
              source: "bot",
              hasStepAfterGateClose: null,
            }),
          };
        }
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        return { ok: true, json: async () => ({ messages: [] }) };
      })
    );
    render(
      <BotConversation botId="bot-1" botName="Bot Loja" conversationId="conv-sala" embedded />
    );
    expect(
      await screen.findByText(/tarefa do chat principal: ver produtos na Kiwify/)
    ).toBeTruthy();
    expect(screen.getByText(/esperando seu login na Kiwify/)).toBeTruthy();
  });

  it("fantasma pós-cancelamento antigo: espera cancelada, compositor Enviar", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        if (u.includes("/gate")) {
          return {
            ok: true,
            json: async () => ({
              gate: null,
              run: {
                id: "run-1",
                status: "running",
                objective: "ver produtos na Kiwify",
                botId: "bot-1",
                conversationId: "conv-1",
              },
              superseded: null,
              lastGateClosed: {
                outcome: "cancelled",
                at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
              },
              source: "conversation",
              hasStepAfterGateClose: false,
            }),
          };
        }
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        return { ok: true, json: async () => ({ messages: [] }) };
      })
    );
    render(
      <BotConversation botId="bot-1" botName="Bot Loja" conversationId="conv-1" embedded />
    );
    expect(await screen.findByText("espera cancelada")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Parar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Enviar" })).toBeTruthy();
  });
});

describe("BotConversation — fila drena (restos 349)", () => {
  it("fim do turno relê o gate e a fila sai sem esperar o poll", async () => {
    const encoder = new TextEncoder();
    const releaseRef: { current: (() => void) | null } = { current: null };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        releaseRef.current = () => {
          controller.enqueue(
            encoder.encode(
              'event: done\ndata: {"full":"turno 1 pronto","conversationId":"conv-1"}\n\n'
            )
          );
          controller.close();
        };
      },
    });
    // Primeira leitura do gate só volta DURANTE o turno, dizendo
    // running; as seguintes (refresh de fim de turno) dizem completed.
    let gateCalls = 0;
    const resolveFirstGateRef: { current: ((value: unknown) => void) | null } =
      { current: null };
    const gateDto = (status: string) => ({
      gate: null,
      run: {
        id: "run-1",
        status,
        objective: "ver produtos na Kiwify",
        botId: "bot-1",
        conversationId: "conv-1",
      },
      superseded: null,
      lastGateClosed: null,
      source: "conversation",
      hasStepAfterGateClose: null,
    });
    let chatCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const u = String(url);
        if (/\/gate(\?|$)/.test(u)) {
          gateCalls += 1;
          if (gateCalls === 1) {
            return new Promise((resolve) => {
              resolveFirstGateRef.current = (dto) =>
                resolve({ ok: true, json: async () => dto });
            });
          }
          return { ok: true, json: async () => gateDto("completed") };
        }
        const queueResponse = queueMockResponse(u, init);
        if (queueResponse) return queueResponse;
        if (u.includes("/messages")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        chatCalls += 1;
        if (chatCalls === 1) {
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
            conversationId: "conv-1",
          }),
        };
      })
    );

    render(
      <BotConversation botId="bot-1" botName="Bot Loja" conversationId="conv-1" embedded />
    );
    const input = await screen.findByLabelText("Mensagem para Bot Loja");
    fireEvent.change(input, { target: { value: "primeira tarefa" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(await screen.findByRole("button", { name: "Parar" })).toBeTruthy();

    // Poll velho chega no meio do turno: run running na presença.
    resolveFirstGateRef.current?.(gateDto("running"));
    await new Promise((resolve) => setTimeout(resolve, 50));

    fireEvent.change(input, { target: { value: "segunda tarefa" } });
    fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
    expect(await screen.findByText(/na fila: segunda tarefa/)).toBeTruthy();

    releaseRef.current?.();
    // Sem refresh de fim de turno, a presença seguiria running pelo
    // poll velho e a fila só sairia no próximo poll (4s).
    expect(await screen.findByText("turno da fila pronto")).toBeTruthy();
    expect(chatCalls).toBe(2);
    expect(gateCalls).toBeGreaterThan(1);
  });

  it(
    "enfileirar de novo libera o hold do stop e a fila drena ao fim da execução",
    async () => {
      let phase: "run1" | "run2" | "completed" = "run1";
      const gateDto = () => ({
        gate: null,
        run:
          phase === "completed"
            ? {
                id: "run-2",
                status: "completed",
                objective: "tarefa nova do bot",
                botId: "bot-1",
                conversationId: "conv-1",
              }
            : {
                id: phase === "run1" ? "run-1" : "run-2",
                status: "running",
                objective:
                  phase === "run1" ? "tarefa antiga" : "tarefa nova do bot",
                botId: "bot-1",
                conversationId: "conv-1",
              },
        superseded: null,
        lastGateClosed: null,
        source: "conversation",
        hasStepAfterGateClose: null,
      });
      let chatCalls = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
          const u = String(url);
          if (/\/gate(\?|$)/.test(u)) {
            return { ok: true, json: async () => gateDto() };
          }
          if (u.includes("/api/chat/stop")) {
            return {
              ok: true,
              json: async () => ({
                stopped: true,
                runId: "run-1",
                runIds: ["run-1"],
                status: "stopped",
                objective: "tarefa antiga",
                message: "Parei a tarefa «tarefa antiga».",
                messageId: "msg-stop-1",
                messagePersisted: true,
              }),
            };
          }
          if (u.includes("/api/chat/queue/claim")) {
            return { ok: true, json: async () => ({ claimed: true, item: null }) };
          }
          if (u.includes("/api/chat/queue")) {
            if (init?.method === "POST") {
              const body = JSON.parse(init.body ?? "{}") as { text?: string };
              return {
                ok: true,
                json: async () => ({
                  item: { id: "srv-2", text: body.text ?? "", mode: "queue" },
                  runId: "run-2",
                }),
              };
            }
            return {
              ok: true,
              json: async () => ({
                items: [
                  {
                    id: "srv-held",
                    text: "mensagem segurada",
                    mode: "queue",
                    clientId: "c-held",
                  },
                ],
              }),
            };
          }
          if (u.includes("/api/gates")) {
            return { ok: true, json: async () => ({ gates: [] }) };
          }
          if (u.includes("/messages")) {
            return { ok: true, json: async () => ({ messages: [] }) };
          }
          chatCalls += 1;
          return {
            ok: true,
            headers: { get: (): string => "application/json" },
            json: async () => ({
              message: { content: `executei da fila ${chatCalls}` },
              conversationId: "conv-1",
            }),
          };
        })
      );

      render(
        <BotConversation botId="bot-1" botName="Bot Loja" conversationId="conv-1" embedded />
      );
      const input = await screen.findByLabelText("Mensagem para Bot Loja");
      expect(await screen.findByText(/na fila: mensagem segurada/)).toBeTruthy();

      // Stop segura a fila; a execução seguinte (run-2, outra aba)
      // aparece no refresh pós-stop.
      phase = "run2";
      fireEvent.click(await screen.findByRole("button", { name: "Parar" }));
      expect(
        await screen.findByText("Parei a tarefa «tarefa antiga».")
      ).toBeTruthy();
      // Execução nova (run-2) na presença: compositor em Enfileirar.
      await waitFor(() =>
        expect(input.getAttribute("placeholder")).toContain("Enfileirar")
      );

      // Enfileirar durante a execução nova libera o hold do stop.
      fireEvent.change(input, { target: { value: "nova mensagem" } });
      fireEvent.click(screen.getByRole("button", { name: "Enfileirar" }));
      expect(await screen.findByText(/na fila: nova mensagem/)).toBeTruthy();

      phase = "completed";
      await waitFor(() => expect(chatCalls).toBe(2), { timeout: 7000 });
      expect(await screen.findByText("executei da fila 2")).toBeTruthy();
    },
    10000
  );
});
