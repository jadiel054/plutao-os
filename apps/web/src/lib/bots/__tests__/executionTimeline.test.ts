import { describe, expect, it } from "vitest";
import { buildExecutionTimeline, humanizeExecutionText } from "../executionTimeline";

describe("executionTimeline (PR3)", () => {
  it("ACTION_OK vira frase, nunca JSON cru", () => {
    const out = humanizeExecutionText('{"status":"ACTION_OK","pageTitle":"Kiwify","pageUrl":"https://kiwify.com.br/"}');
    expect(out).toContain("Kiwify"); expect(out).not.toContain("ACTION_OK"); expect(out).not.toContain("{");
  });
  it("WAITING_HUMAN_LOGIN explica card seguro", () => {
    const out = humanizeExecutionText('{"status":"WAITING_HUMAN_LOGIN","pageUrl":"https://kiwify.com.br/login"}');
    expect(out).toContain("card seguro"); expect(out).not.toContain("WAITING_HUMAN_LOGIN");
  });
  it("timeline junta missão, evidência e computador", () => {
    const items = buildExecutionTimeline({
      missions: [{ objective: "Ver produtos", status: "RUNNING", evidenceCount: 2, updatedAt: "2026-12-18T00:00:00Z" }],
      computerStatus: "ready",
      messages: [{ role: "assistant", content: '{"status":"ACTION_OK","pageTitle":"Kiwify"}' }],
    });
    expect(items.length).toBe(3);
    expect(JSON.stringify(items)).not.toContain("ACTION_OK");
  });
});
