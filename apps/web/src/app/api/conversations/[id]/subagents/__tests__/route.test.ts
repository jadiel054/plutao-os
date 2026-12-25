/**
 * Rota dos subagentes da conversa: sem sessão 401, conversa alheia
 * 404, delegação real listada sem cache.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  result: null as unknown,
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: vi.fn(async () => state.user),
}));

vi.mock("@/lib/chat/subagentActivityServer", () => ({
  listConversationSubagents: vi.fn(async () => state.result),
}));

import { GET } from "../route";

const ctx = { params: Promise.resolve({ id: "conv-1" }) };

beforeEach(() => {
  state.user = { id: "user-1" };
  state.result = [];
});

describe("GET /api/conversations/[id]/subagents", () => {
  it("sem sessão responde 401", async () => {
    state.user = null;
    const res = await GET(new Request("http://localhost/x"), ctx);
    expect(res.status).toBe(401);
  });

  it("conversa alheia/inexistente responde 404", async () => {
    state.result = null;
    const res = await GET(new Request("http://localhost/x"), ctx);
    expect(res.status).toBe(404);
  });

  it("lista os subagentes reais sem cache", async () => {
    state.result = [{ id: "m-1", botName: "Bot Loja", state: "executando" }];
    const res = await GET(new Request("http://localhost/x"), ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const data = (await res.json()) as { subagents: unknown[] };
    expect(data.subagents).toHaveLength(1);
  });
});
