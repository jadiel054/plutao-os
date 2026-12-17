/**
 * Instrumentação honesta de latência do turno Live (V1).
 *
 * Mede só o que acontece de verdade neste aparelho, com relógio
 * monotônico injetável para teste: fim da fala do usuário → primeiro
 * token do modelo → primeira cláusula liberada para síntese → início
 * do primeiro áudio, mais a maior espera entre frases (o buraco que o
 * pipeline de síntese existe para fechar) e, no caminho gravado
 * (APK/WebView), o tempo de transcrição. Nada aqui estima nem promete
 * número: marco que não aconteceu fica null e some do resumo.
 */

export type LiveTurnLatency = {
  /** Fim da fala → primeiro token do modelo (null se não chegou). */
  firstTokenMs: number | null;
  /** Fim da fala → primeira cláusula/frase liberada para a voz. */
  firstChunkMs: number | null;
  /** Fim da fala → início do primeiro áudio tocando. */
  firstAudioMs: number | null;
  /** Transcrição do turno gravado (Whisper); null no ouvido do navegador. */
  transcribeMs: number | null;
  /** Síntese da primeira fala (preparo até poder tocar). */
  firstSynthesisMs: number | null;
  /** Maior silêncio entre o fim de uma frase e o início da seguinte. */
  maxGapMs: number | null;
};

export class TurnLatencyTracker {
  private readonly speechEndAt: number;
  private transcribeStartAt: number | null = null;
  private transcribeMs: number | null = null;
  private firstTokenAt: number | null = null;
  private firstChunkAt: number | null = null;
  private firstAudioAt: number | null = null;
  private firstSynthesisMs: number | null = null;
  private lastPlaybackEndAt: number | null = null;
  private maxGapMs: number | null = null;

  constructor(
    private readonly now: () => number = () =>
      typeof performance !== "undefined" ? performance.now() : Date.now(),
    speechEndAt?: number
  ) {
    this.speechEndAt = speechEndAt ?? this.now();
  }

  markTranscribeStart(): void {
    if (this.transcribeStartAt === null) this.transcribeStartAt = this.now();
  }

  markTranscribeEnd(): void {
    if (this.transcribeStartAt !== null && this.transcribeMs === null) {
      this.transcribeMs = Math.max(0, this.now() - this.transcribeStartAt);
    }
  }

  markFirstToken(): void {
    if (this.firstTokenAt === null) this.firstTokenAt = this.now();
  }

  markFirstChunk(): void {
    if (this.firstChunkAt === null) this.firstChunkAt = this.now();
  }

  /** Síntese da primeira fala concluída (duração do preparo). */
  markFirstSynthesis(durationMs: number): void {
    if (this.firstSynthesisMs === null) {
      this.firstSynthesisMs = Math.max(0, durationMs);
    }
  }

  markPlaybackStart(): void {
    const at = this.now();
    if (this.firstAudioAt === null) {
      this.firstAudioAt = at;
      return;
    }
    if (this.lastPlaybackEndAt !== null) {
      const gap = Math.max(0, at - this.lastPlaybackEndAt);
      this.maxGapMs = this.maxGapMs === null ? gap : Math.max(this.maxGapMs, gap);
      this.lastPlaybackEndAt = null;
    }
  }

  markPlaybackEnd(): void {
    this.lastPlaybackEndAt = this.now();
  }

  summary(): LiveTurnLatency {
    const since = (at: number | null) =>
      at === null ? null : Math.max(0, Math.round(at - this.speechEndAt));
    return {
      firstTokenMs: since(this.firstTokenAt),
      firstChunkMs: since(this.firstChunkAt),
      firstAudioMs: since(this.firstAudioAt),
      transcribeMs:
        this.transcribeMs === null ? null : Math.round(this.transcribeMs),
      firstSynthesisMs:
        this.firstSynthesisMs === null
          ? null
          : Math.round(this.firstSynthesisMs),
      maxGapMs: this.maxGapMs === null ? null : Math.round(this.maxGapMs),
    };
  }
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1).replace(".", ",")}s`;
}

/**
 * Linha curta para o palco Live, só com tempos medidos neste aparelho.
 * Sem primeiro áudio medido, não inventa resumo: devolve null.
 */
export function formatLatencyNote(latency: LiveTurnLatency | null): string | null {
  if (!latency || latency.firstAudioMs === null) return null;
  const parts = [`1ª palavra em ${formatSeconds(latency.firstAudioMs)}`];
  if (latency.transcribeMs !== null) {
    parts.push(`transcrição ${formatSeconds(latency.transcribeMs)}`);
  }
  if (latency.firstTokenMs !== null) {
    parts.push(`modelo ${formatSeconds(latency.firstTokenMs)}`);
  }
  if (latency.firstSynthesisMs !== null) {
    parts.push(`síntese ${formatSeconds(latency.firstSynthesisMs)}`);
  }
  if (latency.maxGapMs !== null) {
    parts.push(`maior pausa entre frases ${formatSeconds(latency.maxGapMs)}`);
  }
  return `Último turno medido neste aparelho: ${parts.join(" · ")}.`;
}
