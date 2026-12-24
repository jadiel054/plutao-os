import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  missionEvidence: [] as unknown[],
  conversationId: null as string | null,
  saved: null as Record<string, unknown> | null,
}));

vi.mock("@vercel/blob", () => ({ put: vi.fn() }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            { evidence: state.missionEvidence, conversationId: state.conversationId },
          ],
        }),
      }),
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => {
        state.saved = patch;
        return { where: async () => undefined };
      },
    }),
  }),
}));
vi.mock("@/lib/events/appendConversationEvent", () => ({
  emitAction: vi.fn(),
  emitObservation: vi.fn(),
}));
vi.mock("../client", () => ({
  cancelWorkflowRun: vi.fn(),
  downloadArtifacts: vi.fn(),
  getRunFailureSummary: vi.fn(),
  getRunStatus: vi.fn(),
}));
vi.mock("../service", () => ({
  listActiveArtemisTasks: vi.fn(),
  transitionArtemisTask: vi.fn(),
  updateArtemisTask: vi.fn(),
}));

import { appendTerminalEvidence } from "../poller";

beforeEach(() => {
  state.missionEvidence = [];
  state.conversationId = null;
  state.saved = null;
});

describe("appendTerminalEvidence provenance", () => {
  it("persists successful executor evidence with mission, execution, tool, and artifact identity", async () => {
    const task = {
      id: "artemis-task-1",
      userId: "user-1",
      missionId: "mission-1",
      executionId: "execution-1",
      executor: "playwright",
      deviceSerial: "device-1",
    };

    await appendTerminalEvidence({
      task: task as never,
      status: "done",
      content: "Playwright terminou com sucesso.",
      traceUrl: "/api/artifacts/artifact-1/content",
      artifactId: "artifact-1",
      screenshots: ["shot.png"],
    });

    const savedEvidence = state.saved?.evidence as Array<Record<string, unknown>>;
    expect(savedEvidence).toHaveLength(1);
    expect(savedEvidence[0]).toMatchObject({
      type: "tool_result",
      source: "artemis_poller",
      producer: "runtime_executor",
      toolName: "playwright",
      taskId: null,
      missionId: "mission-1",
      executionId: "execution-1",
      metadata: {
        artemisTaskId: "artemis-task-1",
        artifactId: "artifact-1",
        traceUrl: "/api/artifacts/artifact-1/content",
        screenshots: ["shot.png"],
      },
    });
  });
});
