import { describe, expect, it } from "vitest";
import {
  canCancelMission,
  canRunMission,
  countMissions,
  isTerminalMission,
  missionNeedsAttention,
  missionStatusLabel,
  missionTone,
  missionToneClass,
} from "../missionView";

describe("missionView (UX fatia 4)", () => {
  it("traduz estados para pt-BR e preserva desconhecido", () => {
    expect(missionStatusLabel("RUNNING")).toBe("Rodando");
    expect(missionStatusLabel("waiting_approval")).toBe("Esperando aprovação");
    expect(missionStatusLabel("COMPLETED")).toBe("Concluída");
    expect(missionStatusLabel("ALGO_NOVO")).toBe("ALGO_NOVO");
  });

  it("tom usa só tokens da paleta", () => {
    for (const status of ["COMPLETED", "FAILED", "WAITING_APPROVAL", "RUNNING", "CREATED"]) {
      expect(missionToneClass(status)).toContain("var(--");
      expect(missionToneClass(status)).not.toMatch(/emerald|amber|red-/);
    }
    expect(missionTone("FAILED")).toBe("danger");
    expect(missionTone("WAITING")).toBe("warning");
  });

  it("atenção, terminal e ações", () => {
    expect(missionNeedsAttention("WAITING_APPROVAL")).toBe(true);
    expect(missionNeedsAttention("FAILED")).toBe(true);
    expect(missionNeedsAttention("RUNNING")).toBe(false);
    expect(isTerminalMission("CANCELLED")).toBe(true);
    expect(canRunMission("CREATED")).toBe(true);
    expect(canRunMission("COMPLETED")).toBe(false);
    expect(canCancelMission("RUNNING")).toBe(true);
    expect(canCancelMission("FAILED")).toBe(false);
  });

  it("contadores do Cockpit", () => {
    const counts = countMissions([
      { status: "RUNNING" },
      { status: "WAITING_APPROVAL" },
      { status: "FAILED" },
      { status: "COMPLETED" },
      { status: "CREATED" },
    ]);
    expect(counts).toEqual({ total: 5, running: 1, attention: 2, completed: 1 });
    expect(countMissions([])).toEqual({ total: 0, running: 0, attention: 0, completed: 0 });
  });
});
