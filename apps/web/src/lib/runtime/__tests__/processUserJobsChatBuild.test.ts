import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  processChatBuildJob: vi.fn(),
  claimNextRuntimeJobForUser: vi.fn(),
  completeRuntimeJob: vi.fn(),
  continueRuntimeJob: vi.fn(),
  retryRuntimeJob: vi.fn(),
  renewRuntimeJobLease: vi.fn(),
  releaseResolvedApprovalJobs: vi.fn(),
  releaseAbortedRuntimeJob: vi.fn(),
  waitRuntimeJobForApproval: vi.fn(),
  resolveRuntimeJobOutcome: vi.fn(),
  reconcileRuntimeJobStates: vi.fn(),
  recoverStuckRuntimeJobs: vi.fn(),
}));

vi.mock("@plutao/db", () => ({ runtimeJobs: {} }));
vi.mock("@/lib/security/sanitize", () => ({
  sanitizeError: (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback),
}));
vi.mock("@/lib/chat/buildJobs", () => ({ CHAT_BUILD_JOB_KIND: "chat_build" }));
vi.mock("@/lib/chat/chatBuildJobRunner", () => ({ processChatBuildJob: mocks.processChatBuildJob }));
vi.mock("@/lib/runtime/durableJobs", () => ({
  claimNextRuntimeJobForUser: mocks.claimNextRuntimeJobForUser,
  completeRuntimeJob: mocks.completeRuntimeJob,
  continueRuntimeJob: mocks.continueRuntimeJob,
  retryRuntimeJob: mocks.retryRuntimeJob,
  releaseAbortedRuntimeJob: mocks.releaseAbortedRuntimeJob,
  renewRuntimeJobLease: mocks.renewRuntimeJobLease,
  releaseResolvedApprovalJobs: mocks.releaseResolvedApprovalJobs,
  waitRuntimeJobForApproval: mocks.waitRuntimeJobForApproval,
  reconcileRuntimeJobStates: mocks.reconcileRuntimeJobStates,
  recoverStuckRuntimeJobs: mocks.recoverStuckRuntimeJobs,
  parseRuntimeJobPayload: (raw: unknown) => (raw && typeof raw === "object" ? raw : {}),
  resolveRuntimeJobOutcome: mocks.resolveRuntimeJobOutcome,
  RUNTIME_JOB_LEASE_MS: 8 * 60 * 1000,
}));
vi.mock("@/lib/missions/ownership", () => ({
  getOwnedConversation: vi.fn().mockResolvedValue({ id: "c1" }),
  getOwnedMission: vi.fn().mockResolvedValue({ id: "m1" }),
  getOwnedTaskInMission: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/missions/lifecycle", () => ({
  isMissionStatus: () => true,
  TERMINAL_STATUSES: new Set(["COMPLETED", "FAILED", "CANCELLED"]),
}));
vi.mock("@/lib/cockpit/runAutonomousMissionServer", () => ({ runAutonomousMissionServer: vi.fn() }));
vi.mock("@/lib/runtime/service", () => ({
  completeExecution: vi.fn(),
  getOwnedExecution: vi.fn().mockResolvedValue(null),
  resumeExecution: vi.fn(),
}));
vi.mock("@/lib/missions/graphPersistence", () => ({ ensurePersistedMissionGraph: vi.fn() }));
vi.mock("@plutao/domain", () => ({ getMissionGraphSerialOrder: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: () => makeDb() }));

import { processUserRuntimeJobs } from "@/lib/runtime/processUserJobs";

/** Só a liberação de gates usa o banco neste caminho (retorna vazio). */
function makeDb() {
  const builder = {
    select: () => builder,
    from: () => builder,
    where: () => builder,
    limit: () => builder,
    orderBy: () => builder,
    update: () => builder,
    set: () => builder,
    insert: () => builder,
    values: () => builder,
    returning: () => Promise.resolve([]),
    then: (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve([] as unknown[]).then(res, rej),
  };
  return builder;
}

const chatBuildJob = {
  id: "job-1",
  userId: "u1",
  kind: "chat_build",
  missionId: null,
  executionId: null,
  status: "RUNNING",
  lockToken: "tok-1",
  attempts: 1,
  maxAttempts: 10,
  payload: { conversationId: "c1", userText: "crie um app" },
};

describe("processUserRuntimeJobs — chat_build", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.claimNextRuntimeJobForUser.mockResolvedValueOnce(chatBuildJob).mockResolvedValue(null);
    mocks.releaseResolvedApprovalJobs.mockResolvedValue([]);
    mocks.reconcileRuntimeJobStates.mockResolvedValue({ reconciled: 0 });
    mocks.recoverStuckRuntimeJobs.mockResolvedValue({ stalePending: { count: 0, oldestAvailableAt: null } });
    mocks.retryRuntimeJob.mockResolvedValue({ id: "job-1", status: "PENDING" });
    // Contrato assíncrono: releaseAbortedRuntimeJob retorna Promise (null quando no-op).
    mocks.releaseAbortedRuntimeJob.mockResolvedValue(null);
    mocks.resolveRuntimeJobOutcome.mockReturnValue({ action: "retry", status: "PENDING", reason: "EXECUTION_NOT_TERMINAL" });
  });

  it("usa o claim compartilhado com o worker cron, escopado ao usuário", async () => {
    mocks.processChatBuildJob.mockResolvedValue({ done: true, status: "SUCCEEDED", note: "completed", requeuedPending: false });

    await processUserRuntimeJobs("u1", 4);

    expect(mocks.claimNextRuntimeJobForUser).toHaveBeenCalledWith("u1");
  });

  it("reconcilia e recupera jobs travados também no caminho manual", async () => {
    mocks.processChatBuildJob.mockResolvedValue({ done: true, status: "SUCCEEDED", note: "completed", requeuedPending: false });

    await processUserRuntimeJobs("u1", 4);

    expect(mocks.reconcileRuntimeJobStates).toHaveBeenCalled();
    expect(mocks.recoverStuckRuntimeJobs).toHaveBeenCalledWith({ userId: "u1" });
  });

  it("delega job chat_build ao runner compartilhado sem MISSION_EXECUTION_FIELDS_REQUIRED", async () => {
    mocks.processChatBuildJob.mockResolvedValue({ done: true, status: "SUCCEEDED", note: "completed", requeuedPending: false });

    const result = await processUserRuntimeJobs("u1", 4);

    expect(mocks.processChatBuildJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "job-1", userId: "u1", lockToken: "tok-1" })
    );
    expect(result.processed[0]).toMatchObject({ id: "job-1", status: "SUCCEEDED", kind: "chat_build" });
    expect(JSON.stringify(result.processed)).not.toContain("MISSION_EXECUTION_FIELDS_REQUIRED");
  });

  it("faz retry do job quando o runner falha", async () => {
    mocks.processChatBuildJob.mockRejectedValue(new Error("CHAT_BUILD_MODEL_FAILED"));

    const result = await processUserRuntimeJobs("u1", 4);

    expect(mocks.retryRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1", "CHAT_BUILD_MODEL_FAILED");
    expect(result.processed[0]).toMatchObject({ id: "job-1", status: "ERROR" });
  });

  it("libera o lock no finally com reason worker_abort_recovery", async () => {
    mocks.processChatBuildJob.mockResolvedValue({ done: true, status: "SUCCEEDED", note: "completed", requeuedPending: false });

    await processUserRuntimeJobs("u1", 4);

    expect(mocks.releaseAbortedRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1");
  });
});
