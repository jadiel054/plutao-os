import { beforeEach, describe, expect, it } from "vitest";
import { getLiveState, resetLiveState, setLiveState, subscribeLiveState } from "@/lib/voice/liveStore";
import { liveAvailability } from "@/lib/voice/liveStatus";

describe("liveStore", () => {
  beforeEach(() => resetLiveState());

  it("quem monta depois lê o estado corrente", () => {
    setLiveState({ status: "live", screenSharing: true });
    expect(getLiveState()).toMatchObject({ status: "live", screenSharing: true, error: null });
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

  it("modo grátis publica fase, ouvido e parcial", () => {
    const phases: Array<string | null> = [];
    subscribeLiveState((s) => phases.push(s.phase));
    setLiveState({ status: "live", mode: "free", phase: "ouvindo", ear: "navegador" });
    setLiveState({ partial: "oi nix" });
    setLiveState({ phase: "pensando", partial: "", lastUserText: "oi nix" });
    setLiveState({ phase: "falando", lastReply: "Oi! Pode falar." });
    expect(getLiveState()).toMatchObject({
      mode: "free",
      phase: "falando",
      ear: "navegador",
      lastUserText: "oi nix",
      lastReply: "Oi! Pode falar.",
    });
    expect(phases).toContain("ouvindo");
    expect(phases).toContain("falando");
  });
});

describe("liveAvailability", () => {
  it("sem chave: indisponível com motivo, sem nomear variável", () => {
    const result = liveAvailability({});
    expect(result.available).toBe(false);
    if (!result.available) {
      expect(result.mode).toBeNull();
      expect(result.message).not.toContain("API_KEY");
      expect(result.message).not.toContain("NIX_REALTIME");
      expect(result.message).not.toContain("GROQ");
    }
  });

  it("chave realtime: modo realtime", () => {
    expect(liveAvailability({ NIX_REALTIME_API_KEY: "x" })).toMatchObject({
      available: true,
      mode: "realtime",
    });
    expect(liveAvailability({ OPENAI_API_KEY: "x" }).available).toBe(true);
    expect(liveAvailability({ OPENAI_API_KEY: "  " }).available).toBe(false);
  });

  it("sem realtime mas com modelo gratuito: modo free, nomeado por turnos", () => {
    const result = liveAvailability({ GROQ_API_KEY: "x" });
    expect(result).toMatchObject({ available: true, mode: "free" });
    if (result.available) {
      expect(result.message).toContain("grátis");
      expect(result.message).toContain("turnos");
      expect(result.message).not.toContain("tempo real");
    }
    expect(liveAvailability({ MODEL_API_KEY: "x" })).toMatchObject({ mode: "free" });
  });

  it("realtime tem prioridade sobre o grátis", () => {
    expect(
      liveAvailability({ NIX_REALTIME_API_KEY: "x", GROQ_API_KEY: "y" })
    ).toMatchObject({ mode: "realtime" });
  });
});
