import { beforeEach, describe, expect, it } from "vitest";
import { getLiveState, resetLiveState, setLiveState, subscribeLiveState } from "@/lib/voice/liveStore";
import { liveAvailability } from "@/lib/voice/liveStatus";

describe("liveStore", () => {
  beforeEach(() => resetLiveState());

  it("quem monta depois lê o estado corrente", () => {
    setLiveState({ status: "live", screenSharing: true });
    expect(getLiveState()).toEqual({ status: "live", screenSharing: true, error: null });
  });

  it("assinante recebe mudanças e pode sair", () => {
    const seen: string[] = [];
    const off = subscribeLiveState((s) => seen.push(s.status));
    setLiveState({ status: "connecting" });
    setLiveState({ status: "error", error: "falhou" });
    off();
    setLiveState({ status: "idle" });
    expect(seen).toEqual(["connecting", "error"]);
  });

  it("sem mudança não notifica", () => {
    let calls = 0;
    subscribeLiveState(() => calls++);
    setLiveState({ status: "idle" });
    expect(calls).toBe(0);
  });
});

describe("liveAvailability", () => {
  it("sem chave: indisponível com motivo, sem nomear variável", () => {
    const result = liveAvailability({});
    expect(result.available).toBe(false);
    if (!result.available) {
      expect(result.message).not.toContain("API_KEY");
      expect(result.message).not.toContain("NIX_REALTIME");
    }
  });

  it("com qualquer uma das chaves: disponível", () => {
    expect(liveAvailability({ NIX_REALTIME_API_KEY: "x" }).available).toBe(true);
    expect(liveAvailability({ OPENAI_API_KEY: "x" }).available).toBe(true);
    expect(liveAvailability({ OPENAI_API_KEY: "  " }).available).toBe(false);
  });
});
