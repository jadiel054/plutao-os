import { describe, expect, it } from "vitest";
import { getPack } from "../packs";
import {
  effectiveVoicePath,
  filterVoices,
  friendlyVoiceName,
  genderLabel,
  voiceBadge,
  voiceSubtitle,
  voiceVerificationLines,
} from "../voiceCatalog";

describe("voiceCatalog — seletor amigável", () => {
  it("nome amigável manda: Supertonic F1 vira Sarah, código vira selo", () => {
    const pack = getPack("supertonic-pt-br")!;
    const f1 = pack.voices.find((v) => v.id === "F1")!;
    expect(friendlyVoiceName(f1)).toBe("Sarah");
    expect(voiceBadge(f1)).toBe("F1");
    expect(voiceSubtitle(f1)).toBe("Feminino · Português (Brasil)");
  });

  it("Female/Male viram Feminino/Masculino, nunca o rótulo bruto", () => {
    expect(genderLabel("Female")).toBe("Feminino");
    expect(genderLabel("Male")).toBe("Masculino");
    const pack = getPack("kokoro-en")!;
    for (const voice of pack.voices) {
      expect(voiceSubtitle(voice)).not.toMatch(/Female|Male/);
    }
  });

  it("filtro por gênero separa as vozes", () => {
    const pack = getPack("supertonic-pt-br")!;
    expect(filterVoices(pack.voices, "todas")).toHaveLength(10);
    expect(filterVoices(pack.voices, "Female")).toHaveLength(5);
    expect(filterVoices(pack.voices, "Male")).toHaveLength(5);
    const piper = getPack("piper-pt-br")!;
    expect(filterVoices(piper.voices, "Female")).toHaveLength(0);
    expect(friendlyVoiceName(piper.voices[0])).toBe("Faber");
  });

  it("pack baixado mas desligado é nomeado como armadilha, não fingido", () => {
    const path = effectiveVoicePath({
      enabled: false,
      packReady: true,
      packName: "Português BR (Piper · leve · 63 MB)",
    });
    expect(path.path).toBe("aparelho");
    expect(path.packReadyButOff).toBe(true);
    expect(path.explanation).toContain("baixado, mas desligado");
    expect(path.explanation).toContain("muda ou em inglês");
  });

  it("ligado e baixado fala pelo Plutão; ligado sem baixar avisa", () => {
    expect(
      effectiveVoicePath({ enabled: true, packReady: true, packName: "Piper" }).path
    ).toBe("plutao");
    const waiting = effectiveVoicePath({
      enabled: true,
      packReady: false,
      packName: "Piper",
    });
    expect(waiting.path).toBe("aparelho");
    expect(waiting.packReadyButOff).toBe(false);
    expect(waiting.explanation).toContain("ainda não foi baixado");
  });

  it("verificação em duas linhas curtas com o valor interno salvo", () => {
    const pack = getPack("piper-pt-br")!;
    const [saved, path] = voiceVerificationLines({
      pack,
      voice: pack.voices[0],
      enabled: false,
      packReady: true,
    });
    expect(saved).toContain("Faber");
    expect(saved).toContain("pt_BR-faber-medium");
    expect(path).toContain("baixado, mas desligado");
  });
});
