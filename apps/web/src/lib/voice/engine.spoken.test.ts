import { describe, expect, it } from "vitest";
import { defaultVoicePrefs, prepareSpeech, speakText } from "./engine";

/**
 * Sem voz de saída (ambiente sem window/speechSynthesis), speakText
 * precisa dizer spoken=false — antes resolvia como se tivesse falado
 * e a resposta do Live saía muda sem aviso.
 */
describe("speakText — spoken honesto", () => {
  it("sem speechSynthesis, spoken é false", async () => {
    const result = await speakText("Oi, Jadiel.", defaultVoicePrefs());
    expect(result.engine).toBe("native");
    expect(result.spoken).toBe(false);
  });

  it("texto vazio não finge fala", async () => {
    const result = await speakText("   ", defaultVoicePrefs());
    expect(result.spoken).toBe(false);
  });
  it("prepareSpeech sintetiza sem tocar; play diz spoken=false sem voz", async () => {
    const prepared = await prepareSpeech("Oi, Jadiel.", defaultVoicePrefs());
    expect(prepared.engine).toBe("native");
    expect(prepared.synthesisMs).toBeGreaterThanOrEqual(0);
    const result = await prepared.play();
    expect(result).toEqual({ engine: "native", spoken: false });
  });
});
