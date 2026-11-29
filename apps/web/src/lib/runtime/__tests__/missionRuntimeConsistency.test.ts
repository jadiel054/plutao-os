import { describe, expect, it } from "vitest";
import {
  RUNTIME_JOB_LEASE_MS,
  RUNTIME_JOB_STALE_PENDING_MS,
} from "../durableJobs";
import { assessMissionRuntimeConsistency, planMissionRecovery } from "../missionRuntimeConsistency";

const NOW = new Date("2026-11-29T12:00:00.000Z");
const FRESH = new Date(NOW.getTime() - 30_000);
const EXPIRED = new Date(NOW.getTime() - RUNTIME_JOB_LEASE_MS - 60_000);

function assess(input: Parameters<typeof assessMissionRuntimeConsistency>[0]) {
  return assessMissionRuntimeConsistency({ now: NOW, ...input });
}

describe("assessMissionRuntimeConsistency", () => {
  it("missão EXECUTING sem job ativo é inconsistente e recuperável", () => {
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "RUNNING", updatedAt: FRESH },
      jobs: [{ id: "job-1", status: "FAILED", updatedAt: FRESH }],
    });

    expect(result.consistent).toBe(false);
    expect(result.canRecover).toBe(true);
    expect(result.state).toBe("DEAD_JOB_WITH_OPEN_EXECUTION");
    expect(result.jobId).toBe("job-1");
    expect(planMissionRecovery(result)).toEqual({
      action: "requeue_job",
      jobId: "job-1",
      reason: "MISSION_RECOVERY_REQUEUE:MISSION_DEAD_JOB_WITH_OPEN_EXECUTION",
    });
  });

  it("missão EXECUTING sem execution nem job é inconsistente e reenfileira", () => {
    const result = assess({ missionStatus: "EXECUTING", execution: null, jobs: [] });

    expect(result.state).toBe("EXECUTING_WITHOUT_ACTIVE_JOB");
    expect(result.code).toBe("MISSION_EXECUTING_WITHOUT_EXECUTION");
    expect(result.consistent).toBe(false);
    expect(planMissionRecovery(result).action).toBe("enqueue");
  });

  it("missão EXECUTING com execution aberta e sem job é inconsistente", () => {
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "PENDING" },
      jobs: [],
    });

    expect(result.state).toBe("EXECUTING_WITHOUT_ACTIVE_JOB");
    expect(result.code).toBe("MISSION_EXECUTING_WITHOUT_ACTIVE_JOB");
    expect(result.canRecover).toBe(true);
  });

  it("job PENDING recente é consistente (worker ainda vai reivindicar)", () => {
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "PENDING" },
      jobs: [{ id: "job-1", status: "PENDING", availableAt: FRESH }],
    });

    expect(result).toMatchObject({ state: "ACTIVE_JOB", consistent: true, canRecover: false });
    expect(planMissionRecovery(result).action).toBe("none");
  });

  it("job RUNNING com lease renovado é consistente", () => {
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "RUNNING" },
      jobs: [{ id: "job-1", status: "RUNNING", lockedAt: FRESH }],
    });

    expect(result).toMatchObject({ state: "ACTIVE_JOB", consistent: true });
  });

  it("job RUNNING com lease expirado é inconsistente (STALE_RUNNING_JOB)", () => {
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "RUNNING" },
      jobs: [{ id: "job-1", status: "RUNNING", lockedAt: EXPIRED }],
    });

    expect(result).toMatchObject({
      state: "STALE_RUNNING_JOB",
      consistent: false,
      canRecover: true,
      code: "MISSION_STALE_RUNNING_JOB",
    });
    expect(planMissionRecovery(result)).toMatchObject({ action: "requeue_job", jobId: "job-1" });
  });

  it("job RUNNING sem lock é tratado como lease perdido", () => {
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "RUNNING" },
      jobs: [{ id: "job-1", status: "RUNNING", lockedAt: null }],
    });

    expect(result.state).toBe("STALE_RUNNING_JOB");
  });

  it("job PENDING antigo sem claim vira STALE_PENDING_JOB", () => {
    const old = new Date(NOW.getTime() - RUNTIME_JOB_STALE_PENDING_MS - 60_000);
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "PENDING" },
      jobs: [{ id: "job-1", status: "PENDING", availableAt: old }],
    });

    expect(result).toMatchObject({ state: "STALE_PENDING_JOB", consistent: false, canRecover: true });
  });

  it("WAITING_APPROVAL é job ativo (missão aguardando gate não é inconsistente)", () => {
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "RUNNING" },
      jobs: [{ id: "job-1", status: "WAITING_APPROVAL" }],
    });

    expect(result).toMatchObject({ state: "ACTIVE_JOB", consistent: true });
  });

  it("missão terminal é consistente e não recuperável", () => {
    const result = assess({
      missionStatus: "COMPLETED",
      execution: { id: "exec-1", status: "COMPLETED" },
      jobs: [],
    });

    expect(result).toMatchObject({ state: "TERMINAL", consistent: true, canRecover: false });
    expect(planMissionRecovery(result).action).toBe("none");
  });

  it("execution COMPLETED com missão aberta exige verificação (não reenfileira)", () => {
    const result = assess({
      missionStatus: "VERIFYING",
      execution: { id: "exec-1", status: "COMPLETED" },
      jobs: [{ id: "job-1", status: "SUCCEEDED" }],
    });

    expect(result).toMatchObject({
      state: "EXECUTION_COMPLETED_MISSION_OPEN",
      consistent: false,
      canRecover: false,
    });
    expect(planMissionRecovery(result).action).toBe("none");
  });

  it("execution FAILED com missão aberta pode ser retomada com nova execution", () => {
    const result = assess({
      missionStatus: "EXECUTING",
      execution: { id: "exec-1", status: "FAILED" },
      jobs: [{ id: "job-1", status: "FAILED" }],
    });

    expect(result.state).toBe("EXECUTION_TERMINAL_MISSION_OPEN");
    expect(planMissionRecovery(result)).toEqual({
      action: "enqueue",
      reason: "MISSION_EXECUTION_TERMINAL_MISSION_OPEN",
    });
  });

  it("missão criada sem execution é apenas 'não iniciada'", () => {
    const result = assess({ missionStatus: "CREATED", execution: null, jobs: [] });
    expect(result).toMatchObject({ state: "NOT_STARTED", consistent: true, canRecover: false });
  });
});
