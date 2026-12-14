/**
 * Apresentação amigável do catálogo de vozes (seletor de voz).
 *
 * Antes o seletor era um <select> nativo estreito com o rótulo técnico
 * bruto em fonte grande ("Supertonic F1 (pt-BR · Female · Sarah)").
 * Aqui o nome amigável manda, gênero vira Feminino/Masculino e o resto
 * desce para subtítulo/selo — padrão da lista de vozes dos prints de
 * referência, com a identidade do Plutão. O valor interno salvo
 * continua sendo o id da voz (nada muda no banco).
 */
import type { VoiceEntry, VoicePackMeta } from "./packs";

export type VoiceGenderFilter = "todas" | "Female" | "Male";

export function genderLabel(gender: VoiceEntry["gender"]): string {
  return gender === "Female" ? "Feminino" : "Masculino";
}

/**
 * Nome que a pessoa lê primeiro. No Supertonic o nome técnico é
 * "Supertonic F1" e o nome de verdade está no grade ("Sarah") — é ele
 * que aparece em destaque. Nas outras, o próprio nome já é amigável.
 */
export function friendlyVoiceName(voice: VoiceEntry): string {
  if (/^Supertonic [FM]\d$/.test(voice.name) && voice.grade) return voice.grade;
  return voice.name;
}

/** Selo curto ao lado do nome: código interno ou qualidade, sem poluir. */
export function voiceBadge(voice: VoiceEntry): string | null {
  if (/^Supertonic [FM]\d$/.test(voice.name)) return voice.id;
  if (voice.grade && voice.grade !== "medium") return voice.grade;
  return null;
}

/** Subtítulo de uma linha: gênero · idioma. Nunca o rótulo bruto. */
export function voiceSubtitle(voice: VoiceEntry): string {
  const lang = voice.language.toLowerCase().startsWith("pt")
    ? "Português (Brasil)"
    : voice.language.toLowerCase() === "en-gb"
      ? "Inglês (Reino Unido)"
      : "Inglês (EUA)";
  return `${genderLabel(voice.gender)} · ${lang}`;
}

export function filterVoices(
  voices: VoiceEntry[],
  filter: VoiceGenderFilter
): VoiceEntry[] {
  if (filter === "todas") return voices;
  return voices.filter((v) => v.gender === filter);
}

export type EffectiveVoicePath = {
  /** Quem fala de verdade com a configuração atual. */
  path: "plutao" | "aparelho";
  /** Pack baixado mas desligado: a armadilha do print do Jadiel. */
  packReadyButOff: boolean;
  /** Explicação curta e cristalina do que acontece. */
  explanation: string;
};

/**
 * Quem fala de verdade. Pack baixado com "Usar voz do Plutão"
 * desligado NÃO fala pelo pack: fala pela voz do aparelho
 * (speechSynthesis), que sem pt-BR instalada pode sair muda ou em
 * inglês. A tela precisa dizer isso em vez de fingir Piper ativo.
 */
export function effectiveVoicePath(input: {
  enabled: boolean;
  packReady: boolean;
  packName: string;
}): EffectiveVoicePath {
  if (input.enabled && input.packReady) {
    return {
      path: "plutao",
      packReadyButOff: false,
      explanation: `Quem fala: voz do Plutão neste aparelho (${input.packName}), sem sair do navegador.`,
    };
  }
  if (!input.enabled && input.packReady) {
    return {
      path: "aparelho",
      packReadyButOff: true,
      explanation:
        "O pack está baixado, mas desligado: quem fala é a voz do aparelho, que sem português instalado pode sair muda ou em inglês. Ligue para usar a voz do Plutão.",
    };
  }
  if (input.enabled && !input.packReady) {
    return {
      path: "aparelho",
      packReadyButOff: false,
      explanation:
        "Ligado, mas o pack ainda não foi baixado neste aparelho: por enquanto quem fala é a voz do aparelho.",
    };
  }
  return {
    path: "aparelho",
    packReadyButOff: false,
    explanation:
      "Desligado: quem fala é a voz do aparelho, que sem português instalado pode sair muda ou em inglês.",
  };
}

/**
 * Verificação em duas linhas curtas: o que está salvo (valor interno)
 * e quem fala. Cabe no celular sem virar parágrafo técnico.
 */
export function voiceVerificationLines(input: {
  pack: VoicePackMeta;
  voice: VoiceEntry | undefined;
  enabled: boolean;
  packReady: boolean;
}): [string, string] {
  const voiceName = input.voice ? friendlyVoiceName(input.voice) : "—";
  const saved = `Salvo: ${voiceName} · ${input.pack.name} (${input.voice?.id ?? "sem voz"})`;
  const { explanation } = effectiveVoicePath({
    enabled: input.enabled,
    packReady: input.packReady,
    packName: input.pack.name,
  });
  return [saved, explanation];
}
