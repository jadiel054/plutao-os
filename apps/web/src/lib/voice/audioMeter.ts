/**
 * Medidor de energia de áudio da sessão de voz — client-only.
 *
 * Funções PURAS são testáveis; a classe RemoteSpeechMonitor apenas liga um
 * AnalyserNode às amostras e aplica as mesmas funções puras.
 *
 * Uso principal: barge-in local — quando o usuário fala durante a resposta
 * da Nix (WebRTC/TTS local), a orbe detecta energia de voz e dispara a
 * interrupção, sem esperar o VAD do servidor.
 */

export type EnergyClass = "silence" | "voice";

/** RMS das amostras de domínio do tempo (-1..1). Silêncio puro → 0. */
export function rmsFromTimeDomain(data: ArrayLike<number>): number {
  if (!data || data.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    const sample = data[i];
    sum += sample * sample;
  }
  return Math.sqrt(sum / data.length);
}

export type EnergyThresholds = {
  /** RMS acima disso conta como voz (default 0.02 — microfones comuns). */
  speakingRms?: number;
};

const DEFAULT_SPEAKING_RMS = 0.02;

export function classifyEnergy(
  rms: number,
  thresholds: EnergyThresholds = {}
): EnergyClass {
  const speakingRms = thresholds.speakingRms ?? DEFAULT_SPEAKING_RMS;
  if (!Number.isFinite(rms) || rms < 0) return "silence";
  return rms >= speakingRms ? "voice" : "silence";
}

export type SpeechMonitorOptions = {
  onVoiceStart?: () => void;
  onVoiceEnd?: () => void;
  thresholds?: EnergyThresholds;
  /** Intervalo de amostragem em ms (default 120ms). */
  pollMs?: number;
  setTimer?: (handler: () => void, timeoutMs: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

type AnalyserNodeLike = {
  fftSize: number;
  getFloatTimeDomainData(array: Float32Array): void;
};

/**
 * Monitora energia de voz de um stream de mídia (remoto ou microfone).
 * Nunca lança: se AudioContext/AnalyserNode não existirem, fica inativo.
 */
export class SpeechMonitor {
  private analyser: AnalyserNodeLike | null = null;
  private buffer: Float32Array | null = null;
  private timer: unknown = null;
  private speaking = false;
  private stopped = true;

  constructor(
    private readonly getAnalyser: () => AnalyserNodeLike | null,
    private readonly options: SpeechMonitorOptions = {}
  ) {}

  isActive(): boolean {
    return !this.stopped;
  }

  isSpeaking(): boolean {
    return this.speaking;
  }

  start(): void {
    if (!this.stopped) return;
    this.analyser = this.getAnalyser();
    if (!this.analyser) return;
    this.stopped = false;
    this.buffer = new Float32Array(this.analyser.fftSize);
    this.schedulePoll();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
    const wasSpeaking = this.speaking;
    this.speaking = false;
    this.analyser = null;
    this.buffer = null;
    if (wasSpeaking) this.options.onVoiceEnd?.();
  }

  /** Uma rodada de amostragem; exposto para testes determinísticos. */
  poll(): void {
    if (this.stopped || !this.analyser || !this.buffer) return;
    try {
      this.analyser.getFloatTimeDomainData(this.buffer);
    } catch {
      return;
    }
    const rms = rmsFromTimeDomain(this.buffer);
    const energy = classifyEnergy(rms, this.options.thresholds);
    if (energy === "voice" && !this.speaking) {
      this.speaking = true;
      this.options.onVoiceStart?.();
    } else if (energy === "silence" && this.speaking) {
      this.speaking = false;
      this.options.onVoiceEnd?.();
    }
  }

  private schedulePoll(): void {
    const pollMs = this.options.pollMs ?? 120;
    if (this.options.setTimer) {
      this.timer = this.options.setTimer(() => {
        this.timer = null;
        if (this.stopped) return;
        this.poll();
        this.schedulePoll();
      }, pollMs);
    } else if (typeof setInterval === "function") {
      this.timer = setInterval(() => {
        if (this.stopped) return;
        this.poll();
      }, pollMs);
    }
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    if (this.options.clearTimer) {
      this.options.clearTimer(this.timer);
    } else if (typeof clearInterval === "function") {
      clearInterval(this.timer as string | number | undefined);
    }
    this.timer = null;
  }
}
