import { describe, expect, it } from "vitest";
import { buildMissionTimeline } from "@/components/MissionTimeline";

describe("buildMissionTimeline — sem termo interno cru", () => {
  it("status/source/type viram pt-BR", () => {
    const events = buildMissionTimeline({
      missionId: "m1",
      objective: "entrar na Kiwify",
      status: "RUNNING",
      tasks: [{ id: "t1", title: "abrir computer", status: "WAITING_HUMAN" }],
      execution: { id: "e1", status: "EXECUTING", checkpoint: { step: "checkpoint salvo" }, checkpointAt: null },
      evidence: [
        { id: "ev1", type: "observation", content: "ACTION_OK na tela", source: "computer" },
      ],
    });
    const text = events.map((e) => `${e.label} ${e.detail ?? ""}`).join(" | ");
    expect(text).not.toMatch(/RUNNING|WAITING_HUMAN|EXECUTING|ACTION_OK|checkpoint|computer/);
    expect(events.some((e) => e.label === "Estado: trabalhando")).toBe(true);
    expect(events.some((e) => e.label.startsWith("computador ·"))).toBe(true);
  });
});
