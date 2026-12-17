/**
 * Live grátis por turnos (arquitetura B da pesquisa de 2026-12-14):
 * ouvido do navegador (SpeechRecognition pt-BR) ou Whisper na Groq,
 * cérebro Groq gpt-oss-20b com contexto curto, voz do aparelho
 * (SpeechSynthesis) em frases curtas. Half-duplex: não ouve enquanto
 * fala (sem fone há eco), interrupção por toque.
 *
 * Este módulo é puro/compartilhado (cliente e servidor): seleção de
 * ouvido, divisão em frases para o TTS e montagem enxuta do turno.
 * Nunca finge tempo real: o modo é "free" e a UI nomeia isso.
 */

import { buildNixTimeContext, NIX_CHARACTER_SHORT } from "@/lib/agente/nixPrompt";

export type FreeLiveEar = "navegador" | "whisper";
export type FreeLivePhase = "ouvindo" | "pensando" | "falando";

export type TalkTurn = { role: "user" | "assistant"; content: string };

/** Teto de histórico enviado por turno (Groq free: 8.000 tokens/min). */
export const FREE_LIVE_MAX_HISTORY_TURNS = 6;
export const FREE_LIVE_MAX_TURN_CHARS = 600;
export const FREE_LIVE_MAX_INPUT_CHARS = 1_000;
/** Teto de conclusão do turno falado: resposta breve, sem monólogo. */
export const FREE_LIVE_MAX_COMPLETION_TOKENS = 700;

/**
 * Qual ouvido usar neste aparelho. SpeechRecognition não existe em
 * WebView/APK — aí o turno é gravado e transcrito pelo Whisper.
 * Sem nenhum dos dois, null (a UI explica, não finge).
 */
export function chooseEar(capabilities: {
  hasSpeechRecognition: boolean;
  hasMediaRecorder: boolean;
}): FreeLiveEar | null {
  if (capabilities.hasSpeechRecognition) return "navegador";
  if (capabilities.hasMediaRecorder) return "whisper";
  return null;
}

export function earLabel(ear: FreeLiveEar | null): string {
  if (ear === "navegador") return "Ouvindo pelo reconhecimento de voz do navegador";
  if (ear === "whisper") return "Ouvindo por gravação transcrita no servidor (este aparelho não tem reconhecimento no navegador)";
  return "Sem ouvido disponível neste aparelho";
}

/**
 * Turno captado pelo reconhecimento: no Chrome Android a sessão pode
 * encerrar só com resultado parcial (interim), sem final. Descartar a
 * parcial fazia a fala do usuário sumir e a sessão voltar a ouvir como
 * se nada tivesse sido dito — turno captado nunca é descartado.
 */
export function resolveCapturedTurn(finalText: string, interimText: string): string {
  return finalText.trim() || interimText.trim();
}

export function phaseLabel(phase: FreeLivePhase | null): string {
  if (phase === "ouvindo") return "Ouvindo… pode falar";
  if (phase === "pensando") return "Pensando…";
  if (phase === "falando") return "Falando… toque em Interromper para cortar";
  return "Conversa por voz grátis, por turnos";
}

/**
 * Extrai frases completas de um buffer em streaming para o TTS começar
 * a falar antes da resposta terminar. Frase longa sem pontuação é
 * cortada num limite seguro para não travar a voz.
 */
export function extractCompleteSentences(buffer: string): {
  sentences: string[];
  rest: string;
} {
  return extractSpeechChunks(buffer, { firstChunk: false });
}

/** Mínimo de caracteres antes de uma vírgula valer como pausa falável. */
export const FIRST_CLAUSE_MIN_CHARS = 28;
/** Sem pontuação nenhuma, a primeira fala sai neste tamanho (corte em espaço). */
export const FIRST_CLAUSE_MAX_CHARS = 64;

/**
 * Como extractCompleteSentences, mas a PRIMEIRA fala do turno não
 * espera o ponto final: libera na primeira cláusula (vírgula, ponto e
 * vírgula, dois-pontos ou travessão com texto suficiente antes) ou ao
 * atingir FIRST_CLAUSE_MAX_CHARS cortando num espaço. Era um dos
 * vazamentos de latência do Live: o modelo já tinha texto chegando e
 * a Nix ficava muda esperando pontuação completa. As falas seguintes
 * seguem por frase completa — o pipeline de síntese cobre a espera.
 */
export function extractSpeechChunks(
  buffer: string,
  opts: { firstChunk: boolean }
): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let rest = buffer;
  let first = opts.firstChunk;
  for (;;) {
    const match = rest.match(/^([\s\S]*?[.!?…]+["')\]]*)\s+([\s\S]*)$/);
    if (match && match[1].trim().length >= 2) {
      sentences.push(match[1].trim());
      rest = match[2];
      first = false;
      continue;
    }
    if (first) {
      // Cláusula: pontuação de pausa seguida de espaço, com texto
      // suficiente antes. Vírgula decimal ("1,5") não tem espaço
      // depois e nunca casa.
      // Primeira pausa com texto suficiente antes (uma vírgula curta
      // no começo, ex. "Oi, Jadiel, ...", não bloqueia a seguinte).
      let clauseCut = -1;
      for (let i = FIRST_CLAUSE_MIN_CHARS; i < rest.length - 1; i++) {
        if (",;:—".includes(rest[i]) && /\s/.test(rest[i + 1])) {
          clauseCut = i;
          break;
        }
      }
      if (clauseCut >= 0) {
        sentences.push(rest.slice(0, clauseCut + 1).trim());
        rest = rest.slice(clauseCut + 1).trimStart();
        first = false;
        continue;
      }
      if (rest.length >= FIRST_CLAUSE_MAX_CHARS) {
        const cut = rest.lastIndexOf(" ", FIRST_CLAUSE_MAX_CHARS);
        if (cut >= FIRST_CLAUSE_MIN_CHARS) {
          sentences.push(rest.slice(0, cut).trim());
          rest = rest.slice(cut + 1);
          first = false;
          continue;
        }
      }
    }
    if (rest.length > 220) {
      const cut = rest.lastIndexOf(" ", 220);
      if (cut > 80) {
        sentences.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut + 1);
        first = false;
        continue;
      }
    }
    break;
  }
  return { sentences, rest };
}

/** Divide texto completo em frases curtas para o SpeechSynthesis. */
export function splitSentences(text: string): string[] {
  const { sentences, rest } = extractCompleteSentences(text.trim());
  const tail = rest.trim();
  return tail ? [...sentences, tail] : sentences;
}

/** Sanitiza o histórico vindo do cliente: papéis válidos, teto de tamanho. */
export function sanitizeTalkHistory(value: unknown): TalkTurn[] {
  if (!Array.isArray(value)) return [];
  const turns: TalkTurn[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    if (raw.role !== "user" && raw.role !== "assistant") continue;
    if (typeof raw.content !== "string") continue;
    const content = raw.content.trim().slice(0, FREE_LIVE_MAX_TURN_CHARS);
    if (!content) continue;
    turns.push({ role: raw.role, content });
  }
  return turns.slice(-FREE_LIVE_MAX_HISTORY_TURNS);
}

export const FREE_LIVE_SYSTEM_PROMPT = [
  "Você é Nix, o operador do Plutão OS, agora conversando por voz em português brasileiro.",
  NIX_CHARACTER_SHORT,
  "Responda de forma breve e falável: no máximo 3 frases curtas, sem markdown, sem listas, sem emojis, sem URLs.",
  "A conversa é por turnos e a sua resposta será lida em voz alta pelo aparelho.",
  "Não afirme que executou ações, acessou contas ou leu dados que não foram fornecidos nesta conversa; se algo depende de ferramenta ou autorização, diga isso com honestidade e sugira o próximo passo.",
  "Você recebeu o texto transcrito da fala do usuário: nunca diga que não ouviu nem que não entendeu o áudio.",
  "Se a transcrição parecer confusa, responda ao sentido mais provável; se o usuário disser que a sua voz não saiu, reconheça o problema em uma frase curta e continue a conversa.",
].join("\n");

export function buildTalkMessages(input: {
  text: string;
  history: TalkTurn[];
  now?: Date;
}): Array<{ role: "system" | "user" | "assistant"; content: string }> {
  return [
    {
      role: "system",
      content: `${FREE_LIVE_SYSTEM_PROMPT}\n${buildNixTimeContext(input.now)}`,
    },
    ...input.history,
    { role: "user", content: input.text.trim().slice(0, FREE_LIVE_MAX_INPUT_CHARS) },
  ];
}
