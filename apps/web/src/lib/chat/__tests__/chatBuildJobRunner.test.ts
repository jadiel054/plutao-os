import { beforeEach, describe, expect, it, vi } from "vitest";

const runChatBuildFlow = vi.fn();
const updateChatBuildJobState = vi.fn();
const completeRuntimeJob = vi.fn();
const continueRuntimeJob = vi.fn();
const renewRuntimeJobLease = vi.fn();
const getOwnedConversation = vi.fn();
const getModelConfig = vi.fn();
const emitObservation = vi.fn();

vi.mock("@/lib/chat/buildRunner", () => ({
  runChatBuildFlow: (...a: unknown[]) => runChatBuildFlow(...(a as [])),
}));
vi.mock("@/lib/chat/buildJobs", () => ({
  parseChatBuildJobPayload: (raw: unknown) => raw,
  resolveChatBuildRunContext: (p: { userText?: string; buildState?: unknown }) =>
    p.userText || p.buildState ? { userText: p.userText, planText: null } : null,
  updateChatBuildJobState: (...a: unknown[]) => updateChatBuildJobState(...(a as [])),
}));
vi.mock("@/lib/runtime/durableJobs", () => ({
  completeRuntimeJob: (...a: unknown[]) => completeRuntimeJob(...(a as [])),
  continueRuntimeJob: (...a: unknown[]) => continueRuntimeJob(...(a as [])),
  renewRuntimeJobLease: (...a: unknown[]) => renewRuntimeJobLease(...(a as [])),
}));
vi.mock("@/lib/missions/ownership", () => ({
  getOwnedConversation: (...a: unknown[]) => getOwnedConversation(...(a as [])),
}));
vi.mock("@/lib/runtime/model/config", () => ({
  getModelConfig: (...a: unknown[]) => getModelConfig(...(a as [])),
}));
vi.mock("@/lib/events/appendConversationEvent", () => ({
  emitObservation: (...a: unknown[]) => emitObservation(...(a as [])),
}));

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
    getOwnedConversation.mockResolvedValue({ id: "c1" });
    getModelConfig.mockReturnValue({ provider: "openai", model: "gpt-x" });
  });

  it("conclui o job com SUCCEEDED quando o build completa", async () => {
    runChatBuildFlow.mockResolvedValue({ executed: true, status: "completed", iterations: 3, artifactsPersisted: 2 });
    completeRuntimeJob.mockResolvedValue({ id: "job-1", status: "SUCCEEDED" });

    const result = await processChatBuildJob(baseOpts);

    expect(result.done).toBe(true);
    expect(result.status).toBe("SUCCEEDED");
    expect(result.buildStatus).toBe("completed");
    expect(completeRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1", "SUCCEEDED");
    expect(runChatBuildFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        conversationId: "c1",
        userText: "crie um app de tarefas",
        initialState: null,
      })
    );
  });

  it("faz checkpoint e re-enfileira quando o build retorna continuing", async () => {
    runChatBuildFlow.mockResolvedValue({
      executed: true,
      status: "continuing",
      iterations: 2,
      artifactsPersisted: 1,
      continuationState: { iterations: 2 },
    });
    updateChatBuildJobState.mockResolvedValue({});
    continueRuntimeJob.mockResolvedValue({ status: "PENDING" });

    const result = await processChatBuildJob(baseOpts);

    expect(result.done).toBe(false);
    expect(result.note).toBe("continuing");
    expect(result.requeuedPending).toBe(true);
    expect(updateChatBuildJobState).toHaveBeenCalledWith("job-1", { ...payload, buildState: { iterations: 2 } });
    expect(continueRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1");
    expect(emitObservation).toHaveBeenCalled();
  });

  it("re-enfileira sem falhar em build_already_running", async () => {
    runChatBuildFlow.mockResolvedValue({ executed: false, reason: "build_already_running" });
    continueRuntimeJob.mockResolvedValue({ status: "PENDING" });

    const result = await processChatBuildJob(baseOpts);

    expect(result.done).toBe(false);
    expect(result.note).toBe("build_already_running");
    expect(completeRuntimeJob).not.toHaveBeenCalled();
  });

  it("falha fail-closed com CHAT_BUILD_CONTEXT_EMPTY sem contexto", async () => {
    await expect(
      processChatBuildJob({ ...baseOpts, payload: { conversationId: "c1", gateId: null, plan: null, userText: "", buildState: null } })
    ).rejects.toThrow("CHAT_BUILD_CONTEXT_EMPTY");
    expect(runChatBuildFlow).not.toHaveBeenCalled();
  });

  it("falha com MODEL_NOT_CONFIGURED sem modelo", async () => {
    getModelConfig.mockReturnValue(null);
    await expect(processChatBuildJob(baseOpts)).rejects.toThrow("MODEL_NOT_CONFIGURED");
  });

  it("falha com CONVERSATION_NOT_FOUND sem dono da conversa", async () => {
    getOwnedConversation.mockResolvedValue(null);
    await expect(processChatBuildJob(baseOpts)).rejects.toThrow("CONVERSATION_NOT_FOUND");
  });

  it("propaga CHAT_BUILD_MODEL_FAILED quando o modelo não executa", async () => {
    runChatBuildFlow.mockResolvedValue({ executed: false, reason: "model_error" });
    await expect(processChatBuildJob(baseOpts)).rejects.toThrow("CHAT_BUILD_MODEL_FAILED");
  });
});
