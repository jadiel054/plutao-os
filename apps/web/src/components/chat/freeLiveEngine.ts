"use client";

/**
 * Motor do Live grátis por turnos (cliente).
 *
 * Ouvido: SpeechRecognition pt-BR com parciais e reinício no onend
 * (continuous não funciona no Android); sem ele (WebView/APK), grava o
 * turno com detecção simples de silêncio e transcreve no servidor
 * (Whisper). Cérebro: POST /api/nix/live/talk em streaming. Voz:
 * SpeechSynthesis pt-BR frase a frase. Half-duplex — não ouve enquanto
 * pensa/fala, para não se auto-interromper com o eco; interrupção é
 * por toque (interrupt()).
 */
import {
  chooseEar,
  extractCompleteSentences,
  resolveCapturedTurn,
  type FreeLiveEar,
  type FreeLivePhase,
  type TalkTurn,
} from "@/lib/voice/freeLive";
import { sanitizeForSpeech } from "@/lib/voice/sanitizeForSpeech";
import { speakText, stopSpeaking, unlockVoiceOutput, warmUpVoicePack } from "@/lib/voice/engine";
import { loadVoicePrefs, nativeVoiceNote } from "@/lib/voice/prefs";

export type FreeLiveEngineState = {
  phase: FreeLivePhase;
  ear: FreeLiveEar;
  partial: string;
  lastUserText: string;
  lastReply: string;
  /** Aviso honesto quando a voz de saída é a do aparelho sem pt-BR. */
  voiceNote: string | null;
  /** Microfone mutado no palco Live: não ouve até desmutar. */
  muted: boolean;
};

type RecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void)
    | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

function recognitionCtor(): (new () => RecognitionLike) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => RecognitionLike;
    webkitSpeechRecognition?: new () => RecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function detectFreeLiveEar(): FreeLiveEar | null {
  return chooseEar({
    hasSpeechRecognition: recognitionCtor() !== null,
    hasMediaRecorder:
      typeof MediaRecorder !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia),
  });
}

const SILENCE_AFTER_SPEECH_MS = 1_400;
const MAX_RECORD_MS = 30_000;
const SPEECH_RMS_THRESHOLD = 0.02;

export class FreeLiveEngine {
  private active = false;
  private phase: FreeLivePhase = "ouvindo";
  private ear: FreeLiveEar;
  private history: TalkTurn[] = [];
  private recognition: RecognitionLike | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveErrors = 0;
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private audioContext: AudioContext | null = null;
  private silenceTimer: ReturnType<typeof setInterval> | null = null;
  private talkAbort: AbortController | null = null;
  private speakQueue: string[] = [];
  private speaking = false;
  private streamDone = true;
  private partial = "";
  private lastUserText = "";
  private lastReply = "";
  private voiceNote: string | null = null;
  private muted = false;
  private speakGeneration = 0;

  constructor(
    ear: FreeLiveEar,
    private readonly onState: (state: FreeLiveEngineState) => void,
    private readonly onError: (message: string) => void
  ) {
    this.ear = ear;
  }

  private publish(): void {
    this.onState({
      phase: this.phase,
      ear: this.ear,
      partial: this.partial,
      lastUserText: this.lastUserText,
      lastReply: this.lastReply,
      voiceNote: this.voiceNote,
      muted: this.muted,
    });
  }

  private setPhase(phase: FreeLivePhase): void {
    this.phase = phase;
    this.publish();
  }

  start(): void {
    this.active = true;
    // No gesto de iniciar: destrava a saída de áudio e pré-carrega o
    // pack já baixado, para a primeira resposta sair falada pelo Piper
    // em vez de cair muda na voz do aparelho.
    unlockVoiceOutput();
    void loadVoicePrefs()
      .then((prefs) => warmUpVoicePack(prefs))
      .catch(() => undefined);
    this.setPhase("ouvindo");
    void this.listen();
  }

  stop(): void {
    this.active = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.recognition?.abort();
    this.recognition = null;
    this.stopRecording();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.talkAbort?.abort();
    this.talkAbort = null;
    this.speakQueue = [];
    this.speaking = false;
    this.speakGeneration += 1;
    stopSpeaking();
  }

  /** Interrupção por toque: corta a fala/pensamento e volta a ouvir. */
  interrupt(): void {
    if (!this.active || this.phase === "ouvindo") return;
    this.talkAbort?.abort();
    this.talkAbort = null;
    this.speakQueue = [];
    this.speaking = false;
    this.streamDone = true;
    this.speakGeneration += 1;
    stopSpeaking();
    this.partial = "";
    this.setPhase("ouvindo");
    void this.listen();
  }

  /** Mutar de verdade: para de ouvir agora; desmutar volta a ouvir. */
  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    if (muted) {
      if (this.restartTimer) clearTimeout(this.restartTimer);
      this.restartTimer = null;
      this.recognition?.abort();
      this.recognition = null;
      this.stopRecording();
      this.partial = "";
      this.publish();
      return;
    }
    this.publish();
    if (this.active && this.phase === "ouvindo") void this.listen();
  }

  private async listen(): Promise<void> {
    if (!this.active || this.muted || this.phase !== "ouvindo") return;
    if (this.ear === "navegador") this.listenWithRecognition();
    else await this.listenWithRecorder();
  }

  private listenWithRecognition(): void {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      this.onError("Este aparelho não tem reconhecimento de voz no navegador.");
      return;
    }
    const rec = new Ctor();
    this.recognition = rec;
    rec.lang = "pt-BR";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = "";
    let interimText = "";
    rec.onresult = (event) => {
      this.consecutiveErrors = 0;
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) finalText += transcript;
        else interim += transcript;
      }
      interimText = interim;
      this.partial = (finalText + interim).trim();
      this.publish();
    };
    rec.onerror = (event) => {
      const code = event.error ?? "";
      if (code === "not-allowed" || code === "service-not-allowed") {
        this.active = false;
        this.onError(
          "Microfone bloqueado para este site. Libere o microfone nas permissões do navegador e tente de novo."
        );
        return;
      }
      if (code === "audio-capture") {
        this.active = false;
        this.onError("Não foi possível acessar o microfone deste aparelho.");
        return;
      }
      // no-speech/network/aborted: o onend reinicia enquanto estiver ativo.
      this.consecutiveErrors += 1;
      if (this.consecutiveErrors > 8) {
        this.active = false;
        this.onError(
          "O reconhecimento de voz do navegador não está respondendo. Confira a internet e tente de novo."
        );
      }
    };
    rec.onend = () => {
      if (!this.active || this.muted) return;
      // Chrome Android pode encerrar só com parcial, sem final: a fala
      // captada vira turno do mesmo jeito, nunca é descartada.
      const text = resolveCapturedTurn(finalText, interimText);
      this.partial = "";
      if (this.phase === "ouvindo" && text) {
        void this.runTurn(text);
        return;
      }
      if (this.phase === "ouvindo") {
        // Sessão caiu por silêncio (padrão do Android): reinicia.
        this.restartTimer = setTimeout(() => void this.listen(), 250);
      }
    };
    try {
      rec.start();
    } catch {
      this.restartTimer = setTimeout(() => void this.listen(), 400);
    }
  }

  private stopRecording(): void {
    if (this.silenceTimer) clearInterval(this.silenceTimer);
    this.silenceTimer = null;
    if (this.recorder && this.recorder.state !== "inactive") {
      try {
        this.recorder.stop();
      } catch {
        /* já parado */
      }
    }
    this.recorder = null;
    void this.audioContext?.close().catch(() => undefined);
    this.audioContext = null;
  }

  private async listenWithRecorder(): Promise<void> {
    try {
      if (!this.stream) {
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      }
    } catch {
      this.active = false;
      this.onError(
        "Microfone bloqueado ou indisponível. Libere o microfone nas permissões e tente de novo."
      );
      return;
    }
    if (!this.active || this.phase !== "ouvindo") return;

    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find(
      (type) => MediaRecorder.isTypeSupported(type)
    );
    const recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    this.recorder = recorder;
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      if (!this.active || this.muted || this.phase !== "ouvindo") return;
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      if (blob.size < 1_200) {
        // Silêncio/ruído curto: volta a ouvir sem gastar transcrição.
        void this.listen();
        return;
      }
      void this.transcribeAndRun(blob);
    };
    recorder.start(250);

    // Detecção simples de fim de fala por energia do sinal.
    try {
      const context = new AudioContext();
      this.audioContext = context;
      const source = context.createMediaStreamSource(this.stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const startedAt = Date.now();
      let speechStartedAt: number | null = null;
      let lastSpeechAt = Date.now();
      this.silenceTimer = setInterval(() => {
        if (!this.active || this.phase !== "ouvindo") return;
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const rms = Math.sqrt(sum / samples.length);
        const now = Date.now();
        if (rms > SPEECH_RMS_THRESHOLD) {
          if (speechStartedAt === null) speechStartedAt = now;
          lastSpeechAt = now;
        }
        const spokeLongEnough = speechStartedAt !== null && now - speechStartedAt > 500;
        if (
          (spokeLongEnough && now - lastSpeechAt > SILENCE_AFTER_SPEECH_MS) ||
          now - startedAt > MAX_RECORD_MS
        ) {
          this.stopRecording();
        }
      }, 120);
    } catch {
      // Sem análise de energia: grava até o teto e transcreve.
      this.silenceTimer = setInterval(() => this.stopRecording(), MAX_RECORD_MS);
    }
  }

  private async transcribeAndRun(blob: Blob): Promise<void> {
    this.setPhase("pensando");
    try {
      const form = new FormData();
      const extension = blob.type.includes("mp4") ? "mp4" : blob.type.includes("ogg") ? "ogg" : "webm";
      form.append("audio", blob, `turno.${extension}`);
      const response = await fetch("/api/nix/live/transcribe", {
        method: "POST",
        credentials: "same-origin",
        body: form,
      });
      const data = (await response.json().catch(() => ({}))) as {
        text?: string;
        message?: string;
      };
      if (!this.active) return;
      if (!response.ok) {
        this.onError(data.message || "Não foi possível transcrever agora. Tente de novo.");
        this.active = false;
        return;
      }
      const text = (data.text ?? "").trim();
      if (!text) {
        this.partial = "";
        this.setPhase("ouvindo");
        void this.listen();
        return;
      }
      await this.runTurn(text);
    } catch {
      if (!this.active) return;
      this.active = false;
      this.onError("A transcrição falhou agora. Confira a internet e tente de novo.");
    }
  }

  private async runTurn(text: string): Promise<void> {
    this.lastUserText = text;
    this.partial = "";
    this.setPhase("pensando");
    this.streamDone = false;
    const abort = new AbortController();
    this.talkAbort = abort;
    let buffer = "";
    let fullReply = "";
    try {
      const response = await fetch("/api/nix/live/talk", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, history: this.history }),
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        const data = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(data.message || "O modelo gratuito não respondeu agora. Tente de novo.");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const errorIndex = buffer.indexOf("[[ERRO]]");
        if (errorIndex >= 0) {
          const message = buffer.slice(errorIndex + "[[ERRO]]".length).trim();
          buffer = buffer.slice(0, errorIndex);
          const { sentences, rest } = extractCompleteSentences(buffer);
          for (const sentence of sentences) this.enqueueSpeech(sentence);
          if (rest.trim()) this.enqueueSpeech(rest.trim());
          throw new Error(message || "O modelo gratuito não respondeu agora. Tente de novo.");
        }
        const { sentences, rest } = extractCompleteSentences(buffer);
        buffer = rest;
        for (const sentence of sentences) {
          fullReply += (fullReply ? " " : "") + sentence;
          this.enqueueSpeech(sentence);
        }
        if (sentences.length > 0) {
          this.lastReply = fullReply;
          this.publish();
        }
      }
      if (buffer.trim()) {
        fullReply += (fullReply ? " " : "") + buffer.trim();
        this.enqueueSpeech(buffer.trim());
      }
    } catch (cause) {
      if (!this.active || abort.signal.aborted) return;
      this.streamDone = true;
      this.active = false;
      this.speakGeneration += 1;
      stopSpeaking();
      this.onError(cause instanceof Error ? cause.message : "A conversa por voz falhou agora.");
      return;
    }
    if (!this.active || abort.signal.aborted) return;
    this.streamDone = true;
    this.lastReply = fullReply.trim();
    if (this.lastReply) {
      this.history = [
        ...this.history,
        { role: "user" as const, content: text },
        { role: "assistant" as const, content: this.lastReply },
      ].slice(-12);
    }
    this.publish();
    this.maybeFinishSpeaking();
  }

  private enqueueSpeech(sentence: string): void {
    const clean = sanitizeForSpeech(sentence).trim();
    if (!clean) return;
    this.speakQueue.push(clean);
    if (this.phase === "pensando") this.setPhase("falando");
    this.pumpSpeech();
  }

  private pumpSpeech(): void {
    if (this.speaking || !this.active) return;
    const next = this.speakQueue.shift();
    if (!next) {
      this.maybeFinishSpeaking();
      return;
    }
    this.speaking = true;
    const generation = this.speakGeneration;
    // Fala pelo engine de voz do sistema: pack on-device ativo (Piper
    // pt-BR baixado) fala de verdade; sem pack, voz do aparelho. Antes
    // o Live ignorava o pack e dependia só do speechSynthesis, que sem
    // voz pt-BR instalada sai mudo/em inglês sem avisar ninguém.
    void (async () => {
      try {
        const prefs = await loadVoicePrefs();
        if (!this.active || generation !== this.speakGeneration) return;
        const { engine, spoken } = await speakText(next, prefs);
        const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
        const note = !spoken
          ? "A voz de saída não saiu neste aparelho agora; a resposta fica em texto no painel. Confira o volume e o pack de voz em Configurações."
          : nativeVoiceNote({
              engineUsed: engine,
              hasSpeechSynthesis: Boolean(synth),
              hasPtVoice: Boolean(
                synth?.getVoices().some((v) => v.lang.toLowerCase().startsWith("pt"))
              ),
            });
        if (note !== this.voiceNote) {
          this.voiceNote = note;
          this.publish();
        }
      } catch {
        if (generation === this.speakGeneration && this.active) {
          this.voiceNote =
            "A voz de saída falhou agora; a resposta fica em texto no painel. Confira o volume e o pack de voz em Configurações.";
          this.publish();
        }
      } finally {
        if (generation === this.speakGeneration) {
          this.speaking = false;
          if (this.active) this.pumpSpeech();
        }
      }
    })();
  }

  private maybeFinishSpeaking(): void {
    if (!this.active || !this.streamDone || this.speaking || this.speakQueue.length > 0) return;
    if (this.phase === "ouvindo") return;
    this.partial = "";
    this.setPhase("ouvindo");
    void this.listen();
  }
}
