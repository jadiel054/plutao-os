import { describe, expect, it } from "vitest";
import { coldLoadDecision, nativeVoiceNote, parseVoicePrefs } from "../prefs";
import { defaultVoicePrefs } from "../engine";

describe("parseVoicePrefs", () => {
  it("mantém pack Piper ativo salvo", () => {
    const prefs = parseVoicePrefs({
      enabled: true,
      packId: "piper-pt-br",
      voiceId: "pt_BR-faber-medium",
      speed: 1.1,
      volume: 0.8,
    });
    expect(prefs.enabled).toBe(true);
    expect(prefs.packId).toBe("piper-pt-br");
    expect(prefs.speed).toBe(1.1);
  });

  it("lixo vira padrão, nunca quebra a fala", () => {
    expect(parseVoicePrefs(null)).toEqual(defaultVoicePrefs());
    expect(parseVoicePrefs("x")).toEqual(defaultVoicePrefs());
    expect(parseVoicePrefs({ speed: -1, volume: 9 }).speed).toBe(1);
    expect(parseVoicePrefs({ speed: -1, volume: 9 }).volume).toBe(0.9);
  });
});

describe("nativeVoiceNote", () => {
  it("pack on-device falando não gera aviso", () => {
    expect(
      nativeVoiceNote({ engineUsed: "piper", hasSpeechSynthesis: false, hasPtVoice: false })
    ).toBeNull();
  });

  it("voz do aparelho sem pt-BR avisa em vez de sair muda", () => {
    const note = nativeVoiceNote({
      engineUsed: "native",
      hasSpeechSynthesis: true,
      hasPtVoice: false,
    });
    expect(note).toContain("Piper");
  });

  it("sem voz de saída avisa que fica em texto", () => {
    const note = nativeVoiceNote({
      engineUsed: "native",
      hasSpeechSynthesis: false,
      hasPtVoice: false,
    });
    expect(note).toContain("texto");
  });

  it("voz pt-BR do aparelho não gera aviso", () => {
    expect(
      nativeVoiceNote({ engineUsed: "native", hasSpeechSynthesis: true, hasPtVoice: true })
    ).toBeNull();
  });
});

describe("coldLoadDecision (pack baixado, sessão fria)", () => {
  it("sessão pronta fala pelo pack", () => {
    expect(coldLoadDecision({ sessionReady: true, markedReady: true })).toBe("speak");
    expect(coldLoadDecision({ sessionReady: true, markedReady: false })).toBe("speak");
  });

  it("pack baixado espera a sessão carregar em vez de cair na voz muda do aparelho", () => {
    expect(coldLoadDecision({ sessionReady: false, markedReady: true })).toBe("await-load");
  });

  it("pack não baixado: voz do aparelho agora, download em segundo plano", () => {
    expect(coldLoadDecision({ sessionReady: false, markedReady: false })).toBe(
      "native-background"
    );
  });
});
