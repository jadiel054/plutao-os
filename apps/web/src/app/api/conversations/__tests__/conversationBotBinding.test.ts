/**
 * Vínculo bot ↔ conversa nas rotas /api/conversations.
 *
 * A conversa é a fonte de verdade do bot no Chat; por isso a vinculação é
 * validada na criação (POST) e na edição (PATCH), sempre por `loadOwnedBot`.
 * Um botId de outro usuário, inexistente, arquivado ou o perfil principal do
 * Nix responde 404 e nada é gravado.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  agents: [] as Row[],
  conversations: [] as Row[],
  user: { id: "user-1" } as { id: string } | null,
  seq: 0,
}));

vi.mock("@/lib/auth/session", () => ({
  getAuthOrGuestUser: async () => state.user,
}));

vi.mock("@/lib/missions/ownership", () => ({
  getOwnedProject: async () => null,
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: string, val: unknown) => (row: Row) => row[col] === val,
  and:
    (...preds: Array<(row: Row) => boolean>) =>
    (row: Row) =>
      preds.every((pred) => pred(row)),
  desc: (col: string) => ({ desc: col }),
}));

vi.mock("@plutao/db", () => ({
  agents: {
    __table: "agents",
    id: "id",
    userId: "userId",
    kind: "kind",
    name: "name",
    avatar: "avatar",
  },
  conversations: {
    __table: "conversations",
    id: "id",
    userId: "userId",
    title: "title",
    isPinned: "isPinned",
    projectId: "projectId",
    botId: "botId",
    shareToken: "shareToken",
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  },
  projects: { __table: "projects", id: "id", userId: "userId", name: "name" },
}));

vi.mock("@/lib/db", () => {
  const rowsOf = (table: { __table: string }) =>
    table.__table === "agents" ? state.agents : state.conversations;
  return {
    getDb: () => ({
      select: () => ({
        from: (table: { __table: string }) => ({
          where: (pred: (row: Row) => boolean) => ({
            limit: async (n: number) => rowsOf(table).filter(pred).slice(0, n),
          }),
        }),
      }),
      insert: () => ({
        values: (values: Row) => ({
          returning: async () => {
            state.seq += 1;
            const row = { id: `conv-${state.seq}`, ...values };
            state.conversations.push(row);
            return [row];
          },
        }),
      }),
      update: () => ({
        set: (patch: Row) => ({
          where: (pred: (row: Row) => boolean) => ({
            returning: async () => {
              const updated = state.conversations.filter(pred);
              updated.forEach((row) => Object.assign(row, patch));
              return updated;
            },
          }),
        }),
      }),
    }),
  };
});

import { POST } from "../route";
import { PATCH } from "../[id]/route";

function agentRow(over: Row = {}): Row {
  return { id: "bot-1", userId: "user-1", kind: "bot", name: "Atlas", isArchived: false, ...over };
}

function convRow(over: Row = {}): Row {
  return {
    id: "conv-1",
    userId: "user-1",
    title: "Conversa",
    isPinned: false,
    projectId: null,
    botId: null,
    shareToken: null,
    ...over,
  };
}

function postReq(body: unknown) {
  return new Request("http://localhost/api/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

function patchReq(body: unknown) {
  return new Request("http://localhost/api/conversations/conv-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

const params = { params: Promise.resolve({ id: "conv-1" }) } as never;

beforeEach(() => {
  state.agents = [agentRow()];
  state.conversations = [];
  state.user = { id: "user-1" };
  state.seq = 0;
});

describe("POST /api/conversations — vínculo na criação", () => {
  it("sem botId a conversa pertence ao Nix (botId null)", async () => {
    const res = await POST(postReq({ title: "Nova" }));
    expect(res.status).toBe(200);
    expect((await res.json()).conversation.botId).toBeNull();
  });

  it("vincula bot do próprio usuário", async () => {
    const res = await POST(postReq({ title: "Com bot", botId: "bot-1" }));
    expect(res.status).toBe(200);
    expect((await res.json()).conversation.botId).toBe("bot-1");
  });

  it("recusa bot de outro usuário sem criar conversa", async () => {
    state.agents = [agentRow({ userId: "user-2" })];
    const res = await POST(postReq({ title: "Com bot", botId: "bot-1" }));
    expect(res.status).toBe(404);
    expect(state.conversations).toHaveLength(0);
  });

  it("recusa bot arquivado e o perfil principal (kind='primary')", async () => {
    state.agents = [agentRow({ isArchived: true })];
    expect((await POST(postReq({ botId: "bot-1" }))).status).toBe(404);

    state.agents = [agentRow({ kind: "primary", name: "Nix" })];
    expect((await POST(postReq({ botId: "bot-1" }))).status).toBe(404);
    expect(state.conversations).toHaveLength(0);
  });

  it("responde 401 sem sessão", async () => {
    state.user = null;
    expect((await POST(postReq({ botId: "bot-1" }))).status).toBe(401);
  });
});

describe("PATCH /api/conversations/[id] — troca de bot", () => {
  beforeEach(() => {
    state.conversations = [convRow()];
  });

  it("vincula o bot do dono à conversa existente", async () => {
    const res = await PATCH(patchReq({ botId: "bot-1" }), params);
    expect(res.status).toBe(200);
    expect((await res.json()).conversation.botId).toBe("bot-1");
  });

  it("botId null devolve a conversa ao Nix", async () => {
    state.conversations = [convRow({ botId: "bot-1" })];
    const res = await PATCH(patchReq({ botId: null }), params);
    expect(res.status).toBe(200);
    expect((await res.json()).conversation.botId).toBeNull();
  });

  it("recusa bot de outro usuário e mantém o vínculo atual", async () => {
    state.agents = [agentRow({ userId: "user-2" })];
    state.conversations = [convRow({ botId: "bot-atual" })];
    const res = await PATCH(patchReq({ botId: "bot-1" }), params);
    expect(res.status).toBe(404);
    expect(state.conversations[0].botId).toBe("bot-atual");
  });

  it("não permite alterar conversa de outro usuário", async () => {
    state.conversations = [convRow({ userId: "user-2" })];
    const res = await PATCH(patchReq({ botId: "bot-1" }), params);
    expect(res.status).toBe(404);
  });
});
