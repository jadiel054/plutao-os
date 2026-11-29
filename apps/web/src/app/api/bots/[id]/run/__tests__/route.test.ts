import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  user: { id: "u-1" },
  bot: {
    id: "bot-1", userId: "u-1", kind: "bot", name: "Analista", description: "Analisa dados", avatar: null,
    instructions: "Use evidências", tools: ["note", "filesystem"], knowledge: [], model: null,
    memoryEnabled: true, welcomeMessage: null, status: "active", isArchived: false, isFavorite: false,
  },
  createMission: vi.fn(), ensure: vi.fn(), enqueue: vi.fn(), wake: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: vi.fn(async () => mocks.user) }));
vi.mock("@/lib/bots/context", () => ({ loadOwnedBot: vi.fn(async () => mocks.bot) }));
vi.mock("@/lib/bots/runtime", () => ({
  serializeBotMissionContext: vi.fn((context: string | null, bot: { name: string }) =>
    `<plutao-bot-runtime:v1>${JSON.stringify({ context, name: bot.name })}</plutao-bot-runtime:v1>`
  ),
}));
vi.mock("@/lib/missions/createMissionRecord", () => ({ createMissionRecord: mocks.createMission }));
vi.mock("@/lib/runtime/ensure", () => ({ ensureExecutionsTable: mocks.ensure }));
vi.mock("@/lib/runtime/durableJobs", () => ({ enqueueMissionExecutionJob: mocks.enqueue }));
vi.mock("@/lib/runtime/workerQueue", () => ({ publishRuntimeWorkerWake: mocks.wake }));
vi.mock("@/lib/runtime/model/resolveUserConfig", () => ({ resolveUserCloudModelConfig: vi.fn(async () => ({ ok: true, config: {} })) }));

import { POST } from "../route";

afterEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: "u-1" };
  mocks.bot = { ...mocks.bot, status: "active", isArchived: false };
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
    expect(mocks.wake).toHaveBeenCalledWith("mission_enqueued");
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
