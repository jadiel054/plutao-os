import { afterEach, describe, expect, it, vi } from "vitest";
import {
  claimServerQueueItem,
  isTurnExecuting,
  mergeServerQueueItems,
  parseServerQueueItems,
  postChatStop,
  postServerQueueItem,
  prePersistUserMessage,
  stopOutcomeMessage,
} from "../serverQueue";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const body = handler(String(url), init);
      return {
        ok: true,
        status: 200,
        json: async () => body,
      };
    })
  );
  return calls;
}

describe("fila do servidor — cliente (Fatia E)", () => {
  it("parseia itens do GET e descarta inválidos", () => {
    expect(
      parseServerQueueItems({
        items: [
          { id: "1", text: "primeira", mode: "queue", createdAt: "2026-12-20T00:00:00Z", clientId: "c1" },
          { id: "2", text: "  ", mode: "queue" },
          { text: "sem id" },
          { id: "3", text: "agora", mode: "steer" },
        ],
      })
    ).toEqual([
      { id: "1", text: "primeira", mode: "queue", createdAt: "2026-12-20T00:00:00Z", clientId: "c1" },
      { id: "3", text: "agora", mode: "steer", createdAt: null, clientId: null },
    ]);
    expect(parseServerQueueItems(null)).toEqual([]);
    expect(parseServerQueueItems({})).toEqual([]);
  });

  it("POST queue manda conversationId/texto/mode/clientId do contrato", async () => {
    const calls = stubFetch(() => ({
      item: { id: "srv-1", text: "depois liste", mode: "queue" },
      runId: "run-1",
    }));
    const result = await postServerQueueItem({
      conversationId: "conv-1",
      text: "depois liste",
      mode: "queue",
      clientId: "client-1",
    });
    expect(result).toEqual({
      ok: true,
      value: {
        item: { id: "srv-1", text: "depois liste", mode: "queue", createdAt: null, clientId: null },
        runId: "run-1",
      },
    });
    expect(calls[0].url).toBe("/api/chat/queue");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      conversationId: "conv-1",
      text: "depois liste",
      mode: "queue",
      clientId: "client-1",
    });
  });

  it("steer reusa o mesmo clientId (promoção do item, sem duplicar)", async () => {
    const calls = stubFetch(() => ({
      item: { id: "srv-1", text: "agora", mode: "steer" },
      runId: "run-1",
    }));
    await postServerQueueItem({
      conversationId: "conv-1",
      text: "agora",
      mode: "steer",
      clientId: "client-1",
    });
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({
      mode: "steer",
      clientId: "client-1",
    });
  });

  it("claim: claimed autoriza, claimed:false é taken, rede é failed", async () => {
    stubFetch(() => ({ claimed: true, item: { id: "srv-1", text: "x", mode: "queue" } }));
    await expect(
      claimServerQueueItem({ conversationId: "conv-1", itemId: "srv-1" })
    ).resolves.toMatchObject({ kind: "claimed" });

    stubFetch(() => ({ claimed: false, item: null }));
    await expect(
      claimServerQueueItem({ conversationId: "conv-1", itemId: "srv-1" })
    ).resolves.toEqual({ kind: "taken" });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network error");
      })
    );
    await expect(
      claimServerQueueItem({ conversationId: "conv-1", itemId: "srv-1" })
    ).resolves.toMatchObject({ kind: "failed" });
  });

  it("stop manda botId só quando há bot e nomeia o desfecho", async () => {
    const calls = stubFetch(() => ({ stopped: true, runId: "run-1", status: "stopped" }));
    const outcome = await postChatStop({ conversationId: "conv-1", botId: "bot-1" });
    expect(outcome).toEqual({
      kind: "stopped",
      status: "stopped",
      gateCancelledKind: null,
    });
    expect(calls[0].url).toBe("/api/chat/stop");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      conversationId: "conv-1",
      botId: "bot-1",
    });
    expect(stopOutcomeMessage(outcome)).toContain("Parei a execução no servidor");

    stubFetch(() => ({ stopped: false, status: "not_stopped" }));
    const notStopped = await postChatStop({ conversationId: "conv-1" });
    expect(notStopped.kind).toBe("not_stopped");
    expect(stopOutcomeMessage(notStopped)).toContain("não havia execução ativa");
    expect(stopOutcomeMessage({ kind: "failed", error: "x" })).toContain(
      "não consegui confirmar a parada no servidor"
    );
  });

  it("merge do GET não duplica item local (serverId ou clientId)", () => {
    const local = [
      { id: "client-1", serverId: "srv-1", text: "a" },
      { id: "client-2", text: "b" },
    ];
    const merged = mergeServerQueueItems(
      local,
      [
        { id: "srv-1", text: "a", mode: "queue" as const },
        { id: "srv-2", text: "b", mode: "queue" as const, clientId: "client-2" },
        { id: "srv-3", text: "c", mode: "steer" as const },
      ],
      (item) => ({ id: item.id, serverId: item.id, text: item.text })
    );
    expect(merged.map((item) => item.text)).toEqual(["a", "b", "c"]);
  });
});

describe("restos pós-E — cliente", () => {
  it("executando é uma verdade só: local ou run do servidor running", () => {
    expect(isTurnExecuting({ localSending: true, hasActiveController: false })).toBe(true);
    expect(
      isTurnExecuting({ localSending: false, hasActiveController: false, serverRunStatus: "running" })
    ).toBe(true);
    // Esperando login: mensagem despacha (pedido novo/continuação).
    expect(
      isTurnExecuting({ localSending: false, hasActiveController: false, serverRunStatus: "waiting_user" })
    ).toBe(false);
    expect(isTurnExecuting({ localSending: false, hasActiveController: false })).toBe(false);
  });

  it("stop nomeia gate cancelado e fila segurada", () => {
    const message = stopOutcomeMessage(
      { kind: "stopped", status: "stopped", gateCancelledKind: "login_password" },
      { queuedHeld: 2 }
    );
    expect(message).toContain("cancelei a espera de login");
    expect(message).toContain("2 mensagem(ns) continuam na fila");
    expect(message).not.toMatch(/gate|epoch|run/i);
  });

  it("pré-gravação enfileira e reivindica antes do turno", async () => {
    const calls = stubFetch((url) =>
      url.includes("/claim")
        ? { claimed: true, item: { id: "srv-1", text: "tarefa", mode: "queue" } }
        : { item: { id: "srv-1", text: "tarefa", mode: "queue" }, runId: null }
    );
    await expect(
      prePersistUserMessage({ conversationId: "conv-1", text: "tarefa", clientId: "c-1" })
    ).resolves.toBe(true);
    expect(calls.map((c) => c.url)).toEqual(["/api/chat/queue", "/api/chat/queue/claim"]);
  });
});
