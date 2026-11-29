import { beforeEach, describe, expect, it, vi } from "vitest";

const processChatBuildJob = vi.fn();
const completeRuntimeJob = vi.fn();
const continueRuntimeJob = vi.fn();
const retryRuntimeJob = vi.fn();
const renewRuntimeJobLease = vi.fn();
const releaseResolvedApprovalJobs = vi.fn();
const resolveRuntimeJobOutcome = vi.fn();

vi.mock("@plutao/db", () => ({ runtimeJobs: {} }));
vi.mock("@/lib/security/sanitize", () => ({
  sanitizeError: (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback),
}));
vi.mock("@/lib/db", () => ({ getDb: () => makeDb() }));
vi.mock("@/lib/chat/buildJobs", () => ({ CHAT_BUILD_JOB_KIND: "chat_build" }));
vi.mock("@/lib/chat/chatBuildJobRunner", () => ({
  processChatBuildJob: (...a: unknown[]) => processChatBuildJob(...(a as [])),
}));
vi.mock("@/lib/runtime/durableJobs", () => ({
  completeRuntimeJob: (...a: unknown[]) => completeRuntimeJob(...(a as [])),
  continueRuntimeJob: (...a: unknown[]) => continueRuntimeJob(...(a as [])),
  retryRuntimeJob: (...a: unknown[]) => retryRuntimeJob(...(a as [])),
  renewRuntimeJobLease: (...a: unknown[]) => renewRuntimeJobLease(...(a as [])),
  releaseResolvedApprovalJobs: (...a: unknown[]) => releaseResolvedApprovalJobs(...(a as [])),
  parseRuntimeJobPayload: (raw: unknown) => (raw && typeof raw === "object" ? raw : {}),
  resolveRuntimeJobOutcome: (...a: unknown[]) => resolveRuntimeJobOutcome(...(a as [])),
  waitRuntimeJobForApproval: vi.fn(),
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

import { processUserRuntimeJobs } from "@/lib/runtime/processUserJobs";

let updateReturns: unknown[][] = [];
function makeDb() {
  let op = "select";
  const b: Record<string, unknown> = {};
  const builder = {
    select: () => { op = "select"; return builder; },
    from: () => builder,
    where: () => builder,
    limit: () => builder,
    orderBy: () => builder,
    update: () => { op = "update"; return builder; },
    set: () => builder,
    insert: () => { op = "insert"; return builder; },
    values: () => builder,
    returning: () => Promise.resolve(op === "update" ? (updateReturns.shift() ?? []) : []),
    then: (res?: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve([]).then(res, rej),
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
    updateReturns = [];
    releaseResolvedApprovalJobs.mockResolvedValue([]);
    retryRuntimeJob.mockResolvedValue({ id: "job-1", status: "PENDING" });
    resolveRuntimeJobOutcome.mockReturnValue({ action: "retry", status: "PENDING", reason: "EXECUTION_NOT_TERMINAL" });
  });

  it("delega job chat_build ao runner compartilhado sem MISSION_EXECUTION_FIELDS_REQUIRED", async () => {
    updateReturns = [[chatBuildJob]];
    processChatBuildJob.mockResolvedValue({ done: true, status: "SUCCEEDED", note: "completed", requeuedPending: false });

    const result = await processUserRuntimeJobs("u1", 4);

    expect(processChatBuildJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "job-1", userId: "u1", lockToken: "tok-1" })
    );
    expect(result.processed[0]).toMatchObject({ id: "job-1", status: "SUCCEEDED", kind: "chat_build" });
    // Nenhum job foi marcado como erro de campos obrigatórios.
    expect(JSON.stringify(result.processed)).not.toContain("MISSION_EXECUTION_FIELDS_REQUIRED");
  });

  it("faz retry do job quando o runner falha", async () => {
    updateReturns = [[chatBuildJob]];
    processChatBuildJob.mockRejectedValue(new Error("CHAT_BUILD_MODEL_FAILED"));

    const result = await processUserRuntimeJobs("u1", 4);

    expect(retryRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1", "CHAT_BUILD_MODEL_FAILED");
    expect(result.processed[0]).toMatchObject({ id: "job-1", status: "ERROR" });
  });

  it("libera o lock no finally com reason worker_abort_recovery", async () => {
    updateReturns = [[chatBuildJob]];
    processChatBuildJob.mockResolvedValue({ done: true, status: "SUCCEEDED", note: "completed", requeuedPending: false });

    await processUserRuntimeJobs("u1", 4);

    expect(retryRuntimeJob).toHaveBeenCalledWith("job-1", "tok-1", "worker_abort_recovery");
  });
});
