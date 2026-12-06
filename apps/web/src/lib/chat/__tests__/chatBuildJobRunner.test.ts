import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runChatBuildFlow: vi.fn(),
  updateChatBuildJobState: vi.fn(),
  completeRuntimeJob: vi.fn(),
  continueRuntimeJob: vi.fn(),
  renewRuntimeJobLease: vi.fn(),
  getOwnedConversation: vi.fn(),
  getModelConfig: vi.fn(),
  emitObservation: vi.fn(),
}));

vi.mock("@/lib/chat/buildRunner", () => ({ runChatBuildFlow: mocks.runChatBuildFlow }));
vi.mock("@/lib/chat/buildJobs", () => ({
  parseChatBuildJobPayload: (raw: unknown) => raw,
  resolveChatBuildRunContext: (p: { userText?: string; buildState?: unknown }) =>
    p.userText || p.buildState ? { userText: p.userText, planText: null } : null,
  updateChatBuildJobState: mocks.updateChatBuildJobState,
}));
vi.mock("@/lib/runtime/durableJobs", () => ({
  completeRuntimeJob: mocks.completeRuntimeJob,
  continueRuntimeJob: mocks.continueRuntimeJob,
  renewRuntimeJobLease: mocks.renewRuntimeJobLease,
}));
vi.mock("@/lib/missions/ownership", () => ({ getOwnedConversation: mocks.getOwnedConversation }));
vi.mock("@/lib/runtime/model/config", () => ({ getModelConfig: mocks.getModelConfig }));
vi.mock("@/lib/events/appendConversationEvent", () => ({ emitObservation: mocks.emitObservation }));

import { processChatBuildJob } from "@/lib/chat/chatBuildJobRunner";

const payload = {
  conversationId: "c1",
  gateId: null,
  plan: null,
  userText: "crie um app de tarefas",
  buildState: null,
};

const baseOpts = {
  jobId: "job-1",
  userId: "u1",
  payload,
  lockToken: "tok-1",
  budgetMs: 60_000,
  maxIterations: 12,
};

describe("processChatBuildJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOwnedConversation.mockResolvedValue({ id: "c1" });
    mocks.getModelConfig.mockReturnValue({ provider: "openai", model: "gpt-x" });
  });

  it("conclui o job com SUCCEEDED quando o build completa COM evidência", async () => {
    mocks.runChatBuildFlow.mockResolvedValue({
      executed: true,
      status: "completed",
      iterations: 3,
      steps: [{ tool: "write_file", ok: true, detail: "ok" }],
      files: [{ path: "index.html", size: 123 }],
      artifactsPersisted: 2,
    });
    mocks.completeRuntimeJob.mockResolvedValue({ id: "job-1", status: "SUCCEEDED" });

    const result = await processChatBuildJob(baseOpts);

    expect(result.done).toBe(true);
    expect(result.status).toBe("SUCCEEDED");
    expect(result.buildStatus).toBe("completed");
    expect(mocks.completeRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1", "SUCCEEDED");
    expect(mocks.runChatBuildFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        conversationId: "c1",
        userText: "crie um app de tarefas",
        initialState: null,
      })
    );
  });

  it("falha o job com CHAT_BUILD_NO_ARTIFACTS quando o build 'completa' sem evidência", async () => {
    mocks.runChatBuildFlow.mockResolvedValue({
      executed: true,
      status: "completed",
      iterations: 1,
      steps: [],
      files: [],
      artifactsPersisted: 0,
    });
    mocks.completeRuntimeJob.mockResolvedValue({ id: "job-1", status: "FAILED" });

    const result = await processChatBuildJob(baseOpts);

    expect(result.done).toBe(true);
    expect(result.status).toBe("FAILED");
    expect(result.note).toBe("CHAT_BUILD_NO_ARTIFACTS");
    expect(mocks.completeRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1", "FAILED", "CHAT_BUILD_NO_ARTIFACTS");
  });

  it("re-enfileira (não dá SUCCEEDED) quando o build pausa por controle humano", async () => {
    mocks.runChatBuildFlow.mockResolvedValue({
      executed: true,
      status: "paused_for_human",
      iterations: 2,
      steps: [{ tool: "write_file", ok: true, detail: "ok" }],
      files: [{ path: "index.html", size: 123 }],
      artifactsPersisted: 1,
    });
    mocks.continueRuntimeJob.mockResolvedValue({ status: "PENDING" });

    const result = await processChatBuildJob(baseOpts);

    expect(result.done).toBe(false);
    expect(result.status).toBe("PENDING");
    expect(result.note).toBe("paused_for_human");
    expect(result.requeuedPending).toBe(true);
    expect(mocks.completeRuntimeJob).not.toHaveBeenCalled();
    expect(mocks.continueRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1");
  });

  it("faz checkpoint e re-enfileira quando o build retorna continuing", async () => {
    mocks.runChatBuildFlow.mockResolvedValue({
      executed: true,
      status: "continuing",
      iterations: 2,
      artifactsPersisted: 1,
      continuationState: { iterations: 2 },
    });
    mocks.updateChatBuildJobState.mockResolvedValue({});
    mocks.continueRuntimeJob.mockResolvedValue({ status: "PENDING" });

    const result = await processChatBuildJob(baseOpts);

    expect(result.done).toBe(false);
    expect(result.note).toBe("continuing");
    expect(result.requeuedPending).toBe(true);
    expect(mocks.updateChatBuildJobState).toHaveBeenCalledWith("job-1", { ...payload, buildState: { iterations: 2 } });
    expect(mocks.continueRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1");
    expect(mocks.emitObservation).toHaveBeenCalled();
  });

  it("re-enfileira sem falhar em build_already_running", async () => {
    mocks.runChatBuildFlow.mockResolvedValue({ executed: false, reason: "build_already_running" });
    mocks.continueRuntimeJob.mockResolvedValue({ status: "PENDING" });

    const result = await processChatBuildJob(baseOpts);

    expect(result.done).toBe(false);
    expect(result.note).toBe("build_already_running");
    expect(mocks.completeRuntimeJob).not.toHaveBeenCalled();
  });

  it("falha fail-closed com CHAT_BUILD_CONTEXT_EMPTY sem contexto", async () => {
    await expect(
      processChatBuildJob({ ...baseOpts, payload: { conversationId: "c1", gateId: null, plan: null, userText: "", buildState: null } })
    ).rejects.toThrow("CHAT_BUILD_CONTEXT_EMPTY");
    expect(mocks.runChatBuildFlow).not.toHaveBeenCalled();
  });

  it("falha com MODEL_NOT_CONFIGURED sem modelo", async () => {
    mocks.getModelConfig.mockReturnValue(null);
    await expect(processChatBuildJob(baseOpts)).rejects.toThrow("MODEL_NOT_CONFIGURED");
  });

  it("falha com CONVERSATION_NOT_FOUND sem dono da conversa", async () => {
    mocks.getOwnedConversation.mockResolvedValue(null);
    await expect(processChatBuildJob(baseOpts)).rejects.toThrow("CONVERSATION_NOT_FOUND");
  });

  it("propaga CHAT_BUILD_MODEL_FAILED quando o modelo não executa", async () => {
    mocks.runChatBuildFlow.mockResolvedValue({ executed: false, reason: "model_error" });
    await expect(processChatBuildJob(baseOpts)).rejects.toThrow("CHAT_BUILD_MODEL_FAILED");
  });
});
