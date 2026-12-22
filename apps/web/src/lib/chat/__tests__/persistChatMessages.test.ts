import { beforeEach, describe, expect, it, vi } from "vitest";

const emitOrder: string[] = [];

vi.mock("@/lib/events/appendConversationEvent", () => ({
  emitUserMessage: vi.fn(async () => {
    emitOrder.push("user");
  }),
  emitAssistantMessage: vi.fn(async () => {
    emitOrder.push("assistant");
  }),
}));

vi.mock("@plutao/db", () => ({
  conversations: { id: "id" },
  messages: {
    id: "id",
    conversationId: "conversationId",
    role: "role",
    content: "content",
    metadata: "metadata",
    createdAt: "createdAt",
  },
}));

const insertValues = vi.fn(async () => undefined);
const updateSet = vi.fn(() => ({ where: async () => undefined }));

import { emitUserMessage, emitAssistantMessage } from "@/lib/events/appendConversationEvent";
import { persistMessagePair } from "../persistChatMessages";

describe("persistMessagePair events (G2 wiring)", () => {
  beforeEach(() => {
    emitOrder.length = 0;
    vi.clearAllMocks();
  });

  it("emits user then assistant in order", async () => {
    const db = {
      insert: () => ({ values: insertValues }),
      update: () => ({ set: updateSet }),
    };

    await persistMessagePair(db as never, "conv-1", "oi", "olá");
    await new Promise((r) => setTimeout(r, 30));

    expect(insertValues).toHaveBeenCalled();
    expect(emitUserMessage).toHaveBeenCalledWith("conv-1", "oi");
    expect(emitAssistantMessage).toHaveBeenCalledWith("conv-1", "olá");
    expect(emitOrder).toEqual(["user", "assistant"]);
  });

  it("skips when conversationId is null", async () => {
    await persistMessagePair({} as never, null, "a", "b");
    expect(emitUserMessage).not.toHaveBeenCalled();
  });

  it("evidência JSON e metadata exibível gravam limpos (escrita central)", async () => {
    const db = {
      insert: () => ({ values: insertValues }),
      update: () => ({ set: updateSet }),
    };
    await persistMessagePair(
      db as never,
      "conv-1",
      "abra a Wikipedia",
      '{"title":"Wikipédia","url":"https://pt.wikipedia.org/","extract":"Enciclopédia livre"}',
      {
        steps: [
          {
            type: "tool_call",
            toolCall: {
              id: "s1",
              status: "ok",
              gateId: "gate-1",
              fullOutput: '{"status":"ACTION_OK","pageTitle":"Wikipédia","pageUrl":"https://pt.wikipedia.org/"}',
            },
          },
        ],
      }
    );
    await new Promise((r) => setTimeout(r, 30));
    const insertedCalls = insertValues.mock.calls as unknown as Array<
      [Array<{ content: string; metadata?: unknown }>]
    >;
    const inserted = insertedCalls.at(-1)?.[0];
    const assistant = inserted?.[1];
    expect(assistant?.content).toContain("Enciclopédia livre");
    expect(assistant?.content).not.toContain("{");
    const meta = JSON.stringify(assistant?.metadata);
    expect(meta).not.toContain("ACTION_OK");
    expect(meta).toContain("gate-1");
    expect(emitAssistantMessage).toHaveBeenCalledWith(
      "conv-1",
      expect.stringContaining("Enciclopédia livre")
    );
  });

  it("sanitiza credenciais antes de persistir mensagens", async () => {
    const db = {
      insert: () => ({ values: insertValues }),
      update: () => ({ set: updateSet }),
    };
    const secret = "sk_live_TESTSECRET123456";

    await persistMessagePair(db as never, "conv-1", `chave ${secret}`, `retorno ${secret}`);
    await new Promise((r) => setTimeout(r, 30));

    const insertedCalls = insertValues.mock.calls as unknown as Array<[Array<{ content: string }>]>;
    const inserted = insertedCalls.at(-1)?.[0];
    expect(JSON.stringify(inserted)).not.toContain(secret);
    expect(emitUserMessage).toHaveBeenCalledWith("conv-1", expect.not.stringContaining(secret));
    expect(emitAssistantMessage).toHaveBeenCalledWith("conv-1", expect.not.stringContaining(secret));
  });
});

describe("persistMessagePair — linha entregue (restos pós-E)", () => {
  it("consome a mensagem pré-gravada e grava só o assistente", async () => {
    const inserted: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({ limit: async () => [{ id: "msg-entregue" }] }),
          }),
        }),
      }),
      insert: () => ({
        values: async (values: unknown) => {
          inserted.push(values);
        },
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [{ id: "msg-entregue" }],
          }),
        }),
      }),
    };
    await persistMessagePair(db as never, "conv-1", "tarefa original", "pronto");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ role: "assistant", content: "pronto" });
  });
});

describe("persistMessagePair — turno idempotente por clientId (PR-2)", () => {
  function dbWithRow(row: { id: string; metadata: Record<string, unknown> } | null) {
    const inserted: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({ limit: async () => (row ? [row] : []) }),
          }),
        }),
      }),
      insert: () => ({
        values: async (values: unknown) => {
          inserted.push(values);
        },
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => (row ? [{ id: row.id }] : []),
          }),
        }),
      }),
    };
    return { db, inserted };
  }

  it("linha paired/executing do claim: consome e grava só o assistente", async () => {
    const { db, inserted } = dbWithRow({
      id: "msg-1",
      metadata: { clientId: "c-1", queueState: "paired", turnState: "executing" },
    });
    await persistMessagePair(db as never, "conv-1", "tarefa", "pronto", undefined, {
      clientId: "c-1",
    });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ role: "assistant", content: "pronto" });
  });

  it("linha já paired: não grava assistente duplicado", async () => {
    const { db, inserted } = dbWithRow({
      id: "msg-1",
      metadata: { clientId: "c-1", queueState: "paired", turnState: "paired" },
    });
    await persistMessagePair(db as never, "conv-1", "tarefa", "pronto de novo", undefined, {
      clientId: "c-1",
    });
    expect(inserted).toHaveLength(0);
  });

  it("sem linha pré-gravada: par nasce com clientId paired (retry vira duplicate)", async () => {
    const { db, inserted } = dbWithRow(null);
    await persistMessagePair(db as never, "conv-1", "tarefa", "pronto", undefined, {
      clientId: "c-1",
    });
    expect(inserted).toHaveLength(1);
    const pair = inserted[0] as Array<Record<string, unknown>>;
    expect(pair[0]).toMatchObject({
      role: "user",
      metadata: { clientId: "c-1", queueState: "paired", turnState: "paired" },
    });
    expect(pair[1]).toMatchObject({ role: "assistant", content: "pronto" });
  });
});
