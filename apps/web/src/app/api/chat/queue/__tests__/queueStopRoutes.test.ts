/**
 * FATIA E — rotas da fila/stop: auth, validação de entrada e erro
 * nomeado em pt-BR (sem termo interno). O comportamento da fila em si
 * é provado no serviço (serverQueueServer.test.ts); aqui o serviço é
 * mockado e só a borda HTTP é exercitada.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  getAuthOrGuestUser: vi.fn(),
  enqueueServerMessage: vi.fn(),
  listServerQueue: vi.fn(),
  claimServerMessage: vi.fn(),
  discardServerMessage: vi.fn(),
  stopActiveRun: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: h.getAuthOrGuestUser,
}));

vi.mock("@/lib/chat/serverQueueServer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat/serverQueueServer")>();
  return {
    ...actual,
    enqueueServerMessage: h.enqueueServerMessage,
    listServerQueue: h.listServerQueue,
    claimServerMessage: h.claimServerMessage,
    discardServerMessage: h.discardServerMessage,
    stopActiveRun: h.stopActiveRun,
  };
});

import { ServerQueueError } from "@/lib/chat/serverQueueServer";
import { DELETE, GET, POST } from "../route";
import { POST as CLAIM } from "../claim/route";
import { POST as STOP } from "../../stop/route";

const CONV = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";

function req(path: string, body?: unknown, method = "POST") {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  h.getAuthOrGuestUser.mockReset().mockResolvedValue({ id: "user-1" });
  h.enqueueServerMessage.mockReset();
  h.listServerQueue.mockReset();
  h.claimServerMessage.mockReset();
  h.discardServerMessage.mockReset();
  h.stopActiveRun.mockReset();
});

describe("rotas da fila (Fatia E)", () => {
  it("sem auth → 401 e serviço nem é chamado", async () => {
    h.getAuthOrGuestUser.mockResolvedValue(null);
    const res = await POST(req("/api/chat/queue", { conversationId: CONV, text: "oi" }));
    expect(res.status).toBe(401);
    expect(h.enqueueServerMessage).not.toHaveBeenCalled();
  });

  it("POST enfileira e devolve {item,runId}", async () => {
    h.enqueueServerMessage.mockResolvedValue({
      item: { id: ITEM, text: "oi", mode: "queue", createdAt: "2026-12-20T00:00:00.000Z" },
      runId: "run-1",
      duplicate: false,
    });
    const res = await POST(
      req("/api/chat/queue", { conversationId: CONV, text: "oi", mode: "queue", clientId: "c-1" })
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ item: { id: ITEM }, runId: "run-1" });
    expect(h.enqueueServerMessage).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", conversationId: CONV, text: "oi", mode: "queue" })
    );
  });

  it("conversationId inválido → 404 nomeado, sem vazar existência", async () => {
    const res = await POST(req("/api/chat/queue", { conversationId: "não-é-uuid", text: "oi" }));
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "conversa_nao_encontrada" });
  });

  it("fila cheia do serviço vira 409 com mensagem pt-BR sem termo interno", async () => {
    h.enqueueServerMessage.mockRejectedValue(
      new ServerQueueError("fila_cheia", "A fila já tem 3 mensagens esperando.", 409)
    );
    const res = await POST(req("/api/chat/queue", { conversationId: CONV, text: "oi" }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("fila_cheia");
    expect(body.error).not.toMatch(/queueState|epoch|run_|gate/i);
  });

  it("GET lista itens da conversa", async () => {
    h.listServerQueue.mockResolvedValue([{ id: ITEM, text: "oi", mode: "steer" }]);
    const res = await GET(req(`/api/chat/queue?conversationId=${CONV}`, undefined, "GET"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ items: [{ id: ITEM, mode: "steer" }] });
  });

  it("DELETE descarta; itemId inválido devolve discarded:false", async () => {
    h.discardServerMessage.mockResolvedValue({ discarded: true });
    const ok = await DELETE(req("/api/chat/queue", { conversationId: CONV, itemId: ITEM }, "DELETE"));
    await expect(ok.json()).resolves.toEqual({ discarded: true });
    const bad = await DELETE(req("/api/chat/queue", { conversationId: CONV, itemId: "x" }, "DELETE"));
    await expect(bad.json()).resolves.toEqual({ discarded: false });
  });

  it("claim devolve {claimed,item,runId,eventRecorded}; itemId inválido não reivindica", async () => {
    h.claimServerMessage.mockResolvedValue({
      claimed: true,
      item: { id: ITEM, text: "oi", mode: "queue" },
      runId: null,
      eventRecorded: false,
    });
    const res = await CLAIM(req("/api/chat/queue/claim", { conversationId: CONV, itemId: ITEM }));
    await expect(res.json()).resolves.toMatchObject({
      claimed: true,
      item: { id: ITEM },
      eventRecorded: false,
    });
    const bad = await CLAIM(req("/api/chat/queue/claim", { conversationId: CONV, itemId: "x" }));
    await expect(bad.json()).resolves.toMatchObject({
      claimed: false,
      item: null,
      eventRecorded: false,
    });
  });
});

describe("rota do stop (Fatia E)", () => {
  it("stop confirmado devolve stopped/status; sem execução nomeia sem erro HTTP", async () => {
    h.stopActiveRun.mockResolvedValueOnce({ stopped: true, runId: "run-1", status: "stopped" });
    const stopped = await STOP(
      req("/api/chat/stop", {
        conversationId: CONV,
        objectiveHint: "  listar produtos na Kiwify  ",
      })
    );
    expect(stopped.status).toBe(200);
    // objectiveHint da tela atravessa a rota até o serviço.
    expect(h.stopActiveRun).toHaveBeenCalledWith(
      expect.objectContaining({ objectiveHint: "listar produtos na Kiwify" })
    );
    await expect(stopped.json()).resolves.toMatchObject({ stopped: true, status: "stopped" });

    h.stopActiveRun.mockResolvedValueOnce({
      stopped: false,
      reason: "nada_em_execucao",
      message: "Não há nada em execução para parar agora.",
      status: "not_stopped",
    });
    const idle = await STOP(req("/api/chat/stop", { conversationId: CONV }));
    expect(idle.status).toBe(200);
    await expect(idle.json()).resolves.toMatchObject({
      stopped: false,
      reason: "nada_em_execucao",
    });
  });
});
