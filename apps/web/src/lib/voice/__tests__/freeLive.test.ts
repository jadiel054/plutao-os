import { describe, expect, it } from "vitest";
import {
  buildTalkMessages,
  chooseEar,
  earLabel,
  extractCompleteSentences,
  extractSpeechChunks,
  phaseLabel,
  resolveCapturedTurn,
  sanitizeTalkHistory,
  splitSentences,
  FREE_LIVE_MAX_HISTORY_TURNS,
  FREE_LIVE_MAX_TURN_CHARS,
} from "@/lib/voice/freeLive";

describe("chooseEar (fallback de ouvido)", () => {
  it("navegador com reconhecimento: ouvido do navegador", () => {
    expect(chooseEar({ hasSpeechRecognition: true, hasMediaRecorder: true })).toBe("navegador");
    expect(chooseEar({ hasSpeechRecognition: true, hasMediaRecorder: false })).toBe("navegador");
  });

  it("WebView/APK sem reconhecimento: grava e transcreve (whisper)", () => {
    expect(chooseEar({ hasSpeechRecognition: false, hasMediaRecorder: true })).toBe("whisper");
  });

  it("sem nenhum ouvido: null, sem fingir", () => {
    expect(chooseEar({ hasSpeechRecognition: false, hasMediaRecorder: false })).toBeNull();
    expect(earLabel(null)).toContain("Sem ouvido");
    expect(earLabel("whisper")).toContain("transcrita");
  });
});

describe("frases curtas para o TTS", () => {
  it("extrai frases completas do streaming e guarda o resto", () => {
    const { sentences, rest } = extractCompleteSentences(
      "Oi, Jadiel! Tudo certo por aqui. E com voc"
    );
    expect(sentences).toEqual(["Oi, Jadiel!", "Tudo certo por aqui."]);
    expect(rest).toBe("E com voc");
  });

  it("não fecha frase sem espaço depois da pontuação (stream no meio)", () => {
    const { sentences, rest } = extractCompleteSentences("Quase lá.");
    expect(sentences).toEqual([]);
    expect(rest).toBe("Quase lá.");
  });

  it("corta frase longa sem pontuação para a voz não travar", () => {
    const long = "palavra ".repeat(60).trim();
    const { sentences } = extractCompleteSentences(long);
    expect(sentences.length).toBeGreaterThan(0);
    expect(sentences[0].length).toBeLessThanOrEqual(220);
  });

  it("primeira fala sai na primeira cláusula, sem esperar o ponto final", () => {
    const { sentences, rest } = extractSpeechChunks(
      "Consigo te ajudar com isso agora, é só me dizer o que você precisa",
      { firstChunk: true }
    );
    expect(sentences).toEqual(["Consigo te ajudar com isso agora,"]);
    expect(rest).toBe("é só me dizer o que você precisa");
  });

  it("vírgula curta no começo não bloqueia a cláusula seguinte nem decimal corta", () => {
    const { sentences, rest } = extractSpeechChunks(
      "Oi, Jadiel, o total deu 1,5 mil, e já está tudo certo por aqui",
      { firstChunk: true }
    );
    expect(sentences).toEqual(["Oi, Jadiel, o total deu 1,5 mil,"]);
    expect(rest).toBe("e já está tudo certo por aqui");
  });

  it("sem pontuação, primeira fala sai no teto cortando em espaço", () => {
    const long = "palavra ".repeat(30).trim();
    const { sentences, rest } = extractSpeechChunks(long, { firstChunk: true });
    expect(sentences).toHaveLength(1);
    expect(sentences[0].length).toBeLessThanOrEqual(64);
    expect(rest.length).toBeGreaterThan(0);
  });

  it("frases seguintes não cortam em vírgula (só a primeira)", () => {
    const { sentences, rest } = extractSpeechChunks(
      "Consigo te ajudar com isso agora, é só me dizer o que precisa",
      { firstChunk: false }
    );
    expect(sentences).toEqual([]);
    expect(rest).toContain("Consigo");
  });

  it("primeira frase completa curta vence a cláusula", () => {
    const { sentences, rest } = extractSpeechChunks("Oi, Jadiel! Tudo certo por aqui, e com você", {
      firstChunk: true,
    });
    expect(sentences).toEqual(["Oi, Jadiel!"]);
    expect(rest).toBe("Tudo certo por aqui, e com você");
  });

  it("splitSentences fecha o rabo sem pontuação", () => {
    expect(splitSentences("Primeira frase. Segunda sem ponto")).toEqual([
      "Primeira frase.",
      "Segunda sem ponto",
    ]);
    expect(splitSentences("")).toEqual([]);
  });
});

describe("histórico enxuto do turno", () => {
  it("descarta papéis inválidos, vazios e corta tamanho/quantidade", () => {
    const history = sanitizeTalkHistory([
      { role: "system", content: "injeta prompt" },
      { role: "user", content: "  oi  " },
      { role: "assistant", content: "" },
      { role: "assistant", content: "x".repeat(FREE_LIVE_MAX_TURN_CHARS + 50) },
      "lixo",
      null,
    ]);
    expect(history).toHaveLength(2);
    expect(history[0]).toEqual({ role: "user", content: "oi" });
    expect(history[1].content).toHaveLength(FREE_LIVE_MAX_TURN_CHARS);
  });

  it("mantém só os últimos turnos", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: `turno ${i}`,
    }));
    const history = sanitizeTalkHistory(many);
    expect(history).toHaveLength(FREE_LIVE_MAX_HISTORY_TURNS);
    expect(history[history.length - 1].content).toBe("turno 19");
  });

  it("buildTalkMessages: sistema breve + histórico + turno cortado", () => {
    const messages = buildTalkMessages({
      text: "  qual é o plano?  ",
      history: [{ role: "user", content: "oi" }],
    });
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("sem markdown");
    expect(messages[messages.length - 1]).toEqual({
      role: "user",
      content: "qual é o plano?",
    });
  });
});

describe("rótulos honestos de fase", () => {
  it("nomeia ouvindo/pensando/falando e a interrupção por toque", () => {
    expect(phaseLabel("ouvindo")).toContain("Ouvindo");
    expect(phaseLabel("pensando")).toContain("Pensando");
    expect(phaseLabel("falando")).toContain("Interromper");
    expect(phaseLabel(null)).toContain("por turnos");
  });
});

describe("turno captado nunca é descartado", () => {
  it("final presente vence a parcial", () => {
    expect(resolveCapturedTurn("sua voz não saiu", "sua voz")).toBe("sua voz não saiu");
  });

  it("sessão que encerra só com parcial vira turno (Chrome Android)", () => {
    expect(resolveCapturedTurn("", "  sua voz não saiu  ")).toBe("sua voz não saiu");
    expect(resolveCapturedTurn("  ", "")).toBe("");
  });

  it("prompt nunca manda dizer que não ouviu", () => {
    const messages = buildTalkMessages({ text: "sua voz não saiu", history: [] });
    expect(messages[0].content).toContain("nunca diga que não ouviu");
    expect(messages[0].content).not.toContain("peça para repetir");
  });
});
