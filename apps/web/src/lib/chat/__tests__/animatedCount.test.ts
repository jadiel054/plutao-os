import { describe, expect, it } from "vitest";
import { animatedCountValue, messageEntranceDelayMs } from "../animatedCount";

describe("animatedCountValue", () => {
  it("começa no valor atual e pousa no alvo", () => {
    expect(animatedCountValue(3, 10, 0)).toBe(3);
    expect(animatedCountValue(3, 10, 1)).toBe(10);
    expect(animatedCountValue(10, 3, 1)).toBe(3);
  });
  it("é monotônico e limita o progresso", () => {
    const mid = animatedCountValue(0, 100, 0.5);
    expect(mid).toBeGreaterThan(50);
    expect(mid).toBeLessThan(100);
    expect(animatedCountValue(0, 100, 2)).toBe(100);
    expect(animatedCountValue(0, 100, -1)).toBe(0);
  });
});

describe("messageEntranceDelayMs", () => {
  it("cascata curta com teto", () => {
    expect(messageEntranceDelayMs(0)).toBe(0);
    expect(messageEntranceDelayMs(3)).toBe(135);
    expect(messageEntranceDelayMs(50)).toBe(360);
  });
});
