import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  user: { id: "u-1" },
  bot: {
    id: "bot-1", userId: "u-1", kind: "bot", name: "Analista", description: "Analisa dados", avatar: null,
    instructions: "Use evidências", tools: ["note", "filesystem"], knowledge: [], model: null as string | null,
    memoryEnabled: true, welcomeMessage: null, status: "active", isArchived: false, isFavorite: false,
  },
  createMission: vi.fn(), ensure: vi.fn(), enqueue: vi.fn(),
  resolveModel: vi.fn(async () => ({ ok: true, config: {}, route: {}, preferredModel: null, selectedModel: null, source: "account" })),
  serialize: vi.fn((context: string | null, bot: { name: string; model: string | null }) =>
    `<plutao-bot-runtime:v1>${JSON.stringify({ context, name: bot.name, model: bot.model })}</plutao-bot-runtime:v1>`
  ),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: vi.fn(async () => mocks.user) }));
vi.mock("@/lib/bots/context", () => ({ loadOwnedBot: vi.fn(async () => mocks.bot) }));
vi.mock("@/lib/bots/runtime", () => ({
  serializeBotMissionContext: mocks.serialize,
}));
vi.mock("@/lib/missions/createMissionRecord", () => ({ createMissionRecord: mocks.createMission }));
vi.mock("@/lib/runtime/ensure", () => ({ ensureExecutionsTable: mocks.ensure }));
vi.mock("@/lib/runtime/durableJobs", () => ({ enqueueMissionExecutionJob: mocks.enqueue }));
vi.mock("@/lib/runtime/model/resolveUserConfig", () => ({ resolveUserBotCloudModelConfig: mocks.resolveModel }));
vi.mock("@/lib/preferences/privacyServer", () => ({
  getPrivacyPreferences: vi.fn(async () => ({ memories: true, shareLinks: true })),
}));
vi.mock("@/lib/bots/memories", () => ({
  recallBotMemories: vi.fn(async () => [{ id: "mem-1", content: "fato útil", kind: "confirmed" }]),
}));

import { POST } from "../route";

afterEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: "u-1" };
  mocks.bot = { ...mocks.bot, model: null, status: "active", isArchived: false };
  mocks.resolveModel.mockResolvedValue({ ok: true, config: {}, route: {}, preferredModel: null, selectedModel: null, source: "account" });
});

describe("POST /api/bots/:id/run", () => {
  it("uses the owned bot profile and enqueues a durable job", async () => {
    mocks.createMission.mockResolvedValue({ mission: { id: "mission-1" }, deduplicated: false });
    mocks.enqueue.mockResolvedValue({ job: { id: "job-1", status: "PENDING" }, execution: { id: "execution-1" } });
    const response = await POST(new NextRequest("https://plutao.example/api/bots/bot-1/run", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Idempotency-Key": "run-123" },
      body: JSON.stringify({ objective: "Analise o conjunto de dados", context: "Use a tabela Q4" }),
    }), { params: Promise.resolve({ id: "bot-1" }) });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ missionId: "mission-1", jobId: "job-1", status: "PENDING" });
    expect(mocks.createMission).toHaveBeenCalledWith("u-1", expect.objectContaining({
      objective: "Analise o conjunto de dados",
      creationSource: "cockpit",
      context: expect.stringContaining("<plutao-bot-runtime:v1>"),
      idempotencyKey: "bot:bot-1:run-123",
    }));
    expect(mocks.enqueue).toHaveBeenCalledWith(expect.objectContaining({ missionId: "mission-1", userId: "u-1" }));
    // O wake mission_enqueued é publicado dentro de
    // enqueueMissionExecutionJob (wakePendingJob) — o enqueue aqui é mockado,
    // então o wake não é observável nesta camada; o contrato é coberto por
    // durableJobsWake.test.ts.
  });

  it("resolves the bot's own model before enqueueing", async () => {
    mocks.bot = { ...mocks.bot, model: "openai/gpt-4o" };
    mocks.createMission.mockResolvedValue({ mission: { id: "mission-2" }, deduplicated: false });
    mocks.enqueue.mockResolvedValue({ job: { id: "job-2", status: "PENDING" }, execution: { id: "execution-2" } });
    const response = await POST(new NextRequest("https://plutao.example/api/bots/bot-1/run", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ objective: "Analise o conjunto de dados" }),
    }), { params: Promise.resolve({ id: "bot-1" }) });
    expect(response.status).toBe(202);
    expect(mocks.resolveModel).toHaveBeenCalledWith("u-1", "openai/gpt-4o");
    expect(mocks.serialize).toHaveBeenCalledWith(null, expect.objectContaining({ model: "openai/gpt-4o" }), expect.objectContaining({ memories: expect.any(Array) }));
  });

  it("blocks a bot model that the account plan does not allow", async () => {
    mocks.bot = { ...mocks.bot, model: "openai/gpt-4o" };
    mocks.resolveModel.mockImplementationOnce(async () => ({
      ok: false, error: "Plano insuficiente", preferredModel: null,
      selectedModel: "openai/gpt-4o", source: "bot", code: "BOT_MODEL_NOT_ALLOWED_BY_PLAN",
    } as never));
    const response = await POST(new NextRequest("https://plutao.example/api/bots/bot-1/run", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ objective: "Analise o conjunto de dados" }),
    }), { params: Promise.resolve({ id: "bot-1" }) });
    expect(response.status).toBe(403);
    expect(mocks.createMission).not.toHaveBeenCalled();
  });

  it("refuses an archived bot and invalid objectives", async () => {
    mocks.bot = { ...mocks.bot, isArchived: true };
    const archived = await POST(new NextRequest("https://plutao.example/api/bots/bot-1/run", { method: "POST", body: "{}" }), { params: Promise.resolve({ id: "bot-1" }) });
    expect(archived.status).toBe(404);
    mocks.bot = { ...mocks.bot, isArchived: false };
    const invalid = await POST(new NextRequest("https://plutao.example/api/bots/bot-1/run", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ objective: "x" }),
    }), { params: Promise.resolve({ id: "bot-1" }) });
    expect(invalid.status).toBe(400);
  });
});
