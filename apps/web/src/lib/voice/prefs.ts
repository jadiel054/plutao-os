/**
 * Preferências de voz do usuário (pack on-device ativo, velocidade,
 * volume) — fonte única para quem fala: ações da mensagem, assistência
 * rápida e Live grátis. Antes cada caminho lia (ou ignorava) por conta
 * própria, e o Live grátis ignorava o pack baixado (Piper) e falava só
 * pela voz do aparelho, que pode não existir em pt-BR.
 */
import {
  defaultVoicePrefs,
  type VoiceRuntimePrefs,
} from "./engine";

export { coldLoadDecision, type ColdLoadDecision } from "./packs";

export function parseVoicePrefs(raw: unknown): VoiceRuntimePrefs {
  const defaults = defaultVoicePrefs();
  if (!raw || typeof raw !== "object") return defaults;
  const v = raw as Record<string, unknown>;
  return {
    enabled: Boolean(v.enabled),
    packId: typeof v.packId === "string" && v.packId ? v.packId : defaults.packId,
    voiceId: typeof v.voiceId === "string" && v.voiceId ? v.voiceId : defaults.voiceId,
    speed: typeof v.speed === "number" && v.speed > 0 ? v.speed : defaults.speed,
    volume:
      typeof v.volume === "number" && v.volume >= 0 && v.volume <= 1
        ? v.volume
        : defaults.volume,
  };
}

let cached: VoiceRuntimePrefs | null = null;
let cachedAt = 0;

/** Lê as preferências salvas (cache curto); falha vira padrão honesto. */
export async function loadVoicePrefs(): Promise<VoiceRuntimePrefs> {
  const now = Date.now();
  if (cached && now - cachedAt < 60_000) return cached;
  try {
    const res = await fetch("/api/user/preferences", { cache: "no-store" });
    if (!res.ok) {
      cached = defaultVoicePrefs();
      cachedAt = now;
      return cached;
    }
    const data = (await res.json()) as { preferences?: { voice?: unknown } };
    cached = parseVoicePrefs(data.preferences?.voice);
    cachedAt = now;
    return cached;
  } catch {
    return defaultVoicePrefs();
  }
}

/**
 * Aviso honesto quando a resposta vai sair pela voz do aparelho sem
 * voz pt-BR instalada: no Android ela pode sair em inglês ou muda.
 * Com pack on-device ativo (Piper/Kokoro/Supertonic), sem aviso.
 */
export function nativeVoiceNote(input: {
  engineUsed: "kokoro" | "piper" | "supertonic" | "native";
  hasSpeechSynthesis: boolean;
  hasPtVoice: boolean;
}): string | null {
  if (input.engineUsed !== "native") return null;
  if (!input.hasSpeechSynthesis) {
    return "Este aparelho não tem voz de saída no navegador: a resposta fica em texto no painel. Baixe um pack de voz em Configurações para ela falar.";
  }
  if (!input.hasPtVoice) {
    return "Sem voz em português instalada neste aparelho, a resposta pode sair em inglês ou muda. Baixe o pack Piper pt-BR em Configurações ou instale a voz pt-BR do Android.";
  }
  return null;
}
