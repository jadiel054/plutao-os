import { describe, expect, it } from "vitest";
import {
  liveStageControls,
  orbMood,
  orbMoodLabel,
  shouldShowLiveStage,
} from "../liveStage";

describe("liveStage — palco Live", () => {
  it("orbe reage à fase e ao mutar", () => {
    expect(orbMood({ status: "connecting", mode: null, phase: null, muted: false })).toBe(
      "conectando"
    );
    expect(orbMood({ status: "live", mode: "free", phase: "ouvindo", muted: false })).toBe(
      "ouvindo"
    );
    expect(orbMood({ status: "live", mode: "free", phase: "pensando", muted: false })).toBe(
      "pensando"
    );
    expect(orbMood({ status: "live", mode: "free", phase: "falando", muted: false })).toBe(
      "falando"
    );
    expect(orbMood({ status: "live", mode: "free", phase: "ouvindo", muted: true })).toBe(
      "mutado"
    );
    expect(orbMood({ status: "error", mode: null, phase: null, muted: false })).toBe("erro");
    expect(orbMoodLabel("mutado", "free")).toContain("Desmutar");
    expect(orbMoodLabel("ouvindo", "free")).toContain("pode falar");
  });

  it("controles: interromper só no grátis fora da escuta; mutar/encerrar em sessão", () => {
    expect(
      liveStageControls({ status: "live", mode: "free", phase: "falando" })
    ).toEqual({ showInterrupt: true, showMute: true, showEnd: true });
    expect(
      liveStageControls({ status: "live", mode: "free", phase: "ouvindo" }).showInterrupt
    ).toBe(false);
    expect(
      liveStageControls({ status: "live", mode: "realtime", phase: null }).showInterrupt
    ).toBe(false);
    expect(
      liveStageControls({ status: "connecting", mode: null, phase: null })
    ).toEqual({ showInterrupt: false, showMute: false, showEnd: true });
    expect(
      liveStageControls({ status: "idle", mode: null, phase: null }).showEnd
    ).toBe(false);
  });

  it("palco só em sessão ou erro dela", () => {
    expect(shouldShowLiveStage("live")).toBe(true);
    expect(shouldShowLiveStage("connecting")).toBe(true);
    expect(shouldShowLiveStage("error")).toBe(true);
    expect(shouldShowLiveStage("idle")).toBe(false);
  });
});
