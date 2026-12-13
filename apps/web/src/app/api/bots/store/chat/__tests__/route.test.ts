import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Contrato de GET/POST /api/bots/store/chat (F2 parte B): toda resposta é
 * JSON tipado. `storeChat` é mockado (banco + modelo + atividade da parte
 * A fora daqui); o que se testa é auth, validação, shapes e o 502 honesto
 * quando o modelo não responde.
 */

const USER_MESSAGE = {
  id: "msg-user-1",
  role: "user",
  content: "vendi o primeiro produto!",
  createdAt: "2026-12-12T23:14:00.000Z",
  reactions: ["🎉"],
};
const REPLY = {
  id: "msg-bot-1",
  role: "assistant",
  content: "Boa! Primeira venda é a mais difícil.",
  createdAt: "2026-12-12T23:14:05.000Z",
  reactions: [],
};
const STATE = {
  bot: { name: "Bot Loja", avatar: "🛒", handle: "bot-loja.plutao.internal" },
  messages: [USER_MESSAGE, REPLY],
  cards: [
    {
      runKey: "2026-12-12-ranking",
      slot: "ranking",
      status: "done",
      startedAt: "2026-12-12T17:00:00.000Z",
      finishedAt: "2026-12-12T17:06:00.000Z",
      summary: "ranking pronto",
      screenshotDataUrl: null,
    },
  ],
};

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  chatStateImpl: async (): Promise<unknown> => STATE,
  sendImpl: async (): Promise<unknown> => ({
    userMessage: USER_MESSAGE,
    reply: REPLY,
    reaction: "🎉",
  }),
}));

vi.mock("@/lib/auth/session", () => {
  class AuthError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "AuthError";
    }
  }
  return {
    AuthError,
    requireUser: async () => {
      if (!state.user) throw new AuthError("UNAUTHORIZED");
      return state.user;
    },
  };
});

vi.mock("@/lib/bots/storeChat", () => {
  class StoreChatModelUnavailableError extends Error {
    userMessage: unknown;
    reaction: string | null;
    constructor(userMessage: unknown, reaction: string | null) {
      super("STORE_CHAT_MODEL_UNAVAILABLE");
      this.name = "StoreChatModelUnavailableError";
      this.userMessage = userMessage;
      this.reaction = reaction;
    }
  }
  return {
    StoreChatModelUnavailableError,
    getStoreChatState: async () => state.chatStateImpl(),
    sendStoreChatMessage: async () => state.sendImpl(),
  };
});

import { StoreChatModelUnavailableError } from "@/lib/bots/storeChat";
import { GET, POST } from "../route";

const USER = { id: "11111111-1111-1111-1111-111111111111" };

async function bodyOf(res: Response) {
  expect(res.headers.get("content-type")).toContain("application/json");
  return res.json() as Promise<Record<string, unknown>>;
}

function postRequest(body: unknown) {
  return new Request("http://localhost/api/bots/store/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("GET /api/bots/store/chat", () => {
  beforeEach(() => {
    state.user = USER;
    state.chatStateImpl = async () => STATE;
    state.sendImpl = async () => ({ userMessage: USER_MESSAGE, reply: REPLY, reaction: "🎉" });
  });

  it("200 com bot, mensagens (com reações) e cards", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.ok).toBe(true);
    expect(body.bot).toEqual(STATE.bot);
    expect(body.messages).toEqual(STATE.messages);
    expect(body.cards).toEqual(STATE.cards);
  });

  it("401 sem usuário", async () => {
    state.user = null;
    const res = await GET();
    expect(res.status).toBe(401);
    expect((await bodyOf(res)).code).toBe("UNAUTHORIZED");
  });

  it("500 tipado quando a leitura falha", async () => {
    state.chatStateImpl = async () => {
      throw new Error("boom");
    };
    const res = await GET();
    expect(res.status).toBe(500);
    const body = await bodyOf(res);
    expect(body.code).toBe("STORE_CHAT_UNAVAILABLE");
    expect(body.retryable).toBe(true);
  });
});

describe("POST /api/bots/store/chat", () => {
  beforeEach(() => {
    state.user = USER;
    state.sendImpl = async () => ({ userMessage: USER_MESSAGE, reply: REPLY, reaction: "🎉" });
  });

  it("200 com userMessage, reply e reação", async () => {
    const res = await POST(postRequest({ message: "vendi o primeiro produto!" }));
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.ok).toBe(true);
    expect(body.userMessage).toEqual(USER_MESSAGE);
    expect(body.reply).toEqual(REPLY);
    expect(body.reaction).toBe("🎉");
  });

  it("401 sem usuário", async () => {
    state.user = null;
    const res = await POST(postRequest({ message: "oi" }));
    expect(res.status).toBe(401);
    expect((await bodyOf(res)).code).toBe("UNAUTHORIZED");
  });

  it("400 para mensagem vazia, longa demais ou corpo inválido", async () => {
    for (const body of [{ message: "   " }, { message: "a".repeat(2001) }, {}, { message: 42 }]) {
      const res = await POST(postRequest(body));
      expect(res.status).toBe(400);
      expect((await bodyOf(res)).code).toBe("STORE_CHAT_INVALID_MESSAGE");
    }
  });

  it("502 tipado quando o modelo falha, mantendo userMessage e reação", async () => {
    state.sendImpl = async () => {
      throw new StoreChatModelUnavailableError(USER_MESSAGE as never, "🎉");
    };
    const res = await POST(postRequest({ message: "vendi o primeiro produto!" }));
    expect(res.status).toBe(502);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.code).toBe("STORE_CHAT_MODEL_UNAVAILABLE");
    expect(body.retryable).toBe(true);
    expect(body.userMessage).toEqual(USER_MESSAGE);
    expect(body.reaction).toBe("🎉");
    expect(body.reply).toBeUndefined();
  });
});
