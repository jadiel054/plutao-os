import { describe, expect, it } from "vitest";
import {
  TurnLatencyTracker,
  formatLatencyNote,
} from "@/lib/voice/liveLatency";

describe("latência do turno Live (só medido, nada estimado)", () => {
  it("mede fim da fala → token → cláusula → primeiro áudio e a maior pausa", () => {
    let now = 1_000;
    const tracker = new TurnLatencyTracker(() => now);
    now = 1_900;
    tracker.markFirstToken();
    now = 2_100;
    tracker.markFirstChunk();
    tracker.markFirstSynthesis(420);
    now = 2_600;
    tracker.markPlaybackStart();
    now = 4_600;
    tracker.markPlaybackEnd();
    now = 4_750;
    tracker.markPlaybackStart();
    now = 6_000;
    tracker.markPlaybackEnd();
    now = 6_900;
    tracker.markPlaybackStart();

    expect(tracker.summary()).toEqual({
      firstTokenMs: 900,
      firstChunkMs: 1_100,
      firstAudioMs: 1_600,
      transcribeMs: null,
      firstSynthesisMs: 420,
      maxGapMs: 900,
    });
    const note = formatLatencyNote(tracker.summary());
    expect(note).toContain("1ª palavra em 1,6s");
    expect(note).toContain("modelo 0,9s");
    expect(note).toContain("síntese 0,4s");
    expect(note).toContain("maior pausa entre frases 0,9s");
    expect(note).not.toContain("transcrição");
  });

  it("caminho gravado inclui transcrição e o silêncio antes dela", () => {
    let now = 0;
    const tracker = new TurnLatencyTracker(() => now, 0);
    now = 1_400;
    tracker.markTranscribeStart();
    now = 2_300;
    tracker.markTranscribeEnd();
    now = 3_100;
    tracker.markPlaybackStart();

    const summary = tracker.summary();
    expect(summary.transcribeMs).toBe(900);
    expect(summary.firstAudioMs).toBe(3_100);
    expect(formatLatencyNote(summary)).toContain("transcrição 0,9s");
  });

  it("sem primeiro áudio medido, não inventa resumo", () => {
    const tracker = new TurnLatencyTracker(() => 0);
    tracker.markFirstToken();
    expect(tracker.summary().firstAudioMs).toBeNull();
    expect(formatLatencyNote(tracker.summary())).toBeNull();
    expect(formatLatencyNote(null)).toBeNull();
  });

  it("marcos repetidos não sobrescrevem a primeira medição", () => {
    let now = 0;
    const tracker = new TurnLatencyTracker(() => now);
    now = 500;
    tracker.markFirstToken();
    now = 900;
    tracker.markFirstToken();
    tracker.markFirstSynthesis(300);
    tracker.markFirstSynthesis(50);
    expect(tracker.summary().firstTokenMs).toBe(500);
    expect(tracker.summary().firstSynthesisMs).toBe(300);
  });
});
