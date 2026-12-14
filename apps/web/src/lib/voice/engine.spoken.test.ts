import { describe, expect, it } from "vitest";
import { defaultVoicePrefs, speakText } from "./engine";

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
});
