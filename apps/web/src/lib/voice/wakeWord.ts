/**
 * Wake phrase da Nix — ativação por voz ("Hey, Nix" / "Ei, Nix" / "Olá, Nix" /
 * "Plutão") sobre reconhecimento contínuo da Web Speech API.
 *
 * Garantias:
 * - Falha de permissão ("not-allowed"/"service-not-allowed") é PERMANENTE:
 *   o controlador para e não entra em loop de reinício (fail-closed).
 * - Fim de escuta normal ("no-speech", "aborted", "network") reinicia com
 *   atraso fixo — o navegador encerra o reconhecimento continuamente.
 * - Após ativação entra em cooldown e reinicia, para não reativar na mesma
 *   frase ou no eco da própria resposta falada.
 * - Match é case/acento-insensível e só aceita a wake phrase no INÍCIO do
 *   trecho reconhecido; o restante da frase é devolvido como comando.
 */

export type WakeMatch = { wake: string; remainder: string };

const WAKE_VARIANTS = [
  "hey nix",
  "ei nix",
  "ola nix",
  "oi nix",
  "plutao",
] as const;

export function normalizeSpeech(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Detecta a wake phrase no início do trecho; devolve o comando restante. */
export function matchWakePhrase(transcript: string): WakeMatch | null {
  const words = transcript.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  let acc = "";
  for (let i = 0; i < words.length; i += 1) {
    const word = normalizeSpeech(words[i]);
    if (!word) continue;
    acc = acc ? acc + " " + word : word;
    for (const wake of WAKE_VARIANTS) {
      if (acc === wake) {
        return { wake, remainder: words.slice(i + 1).join(" ") };
      }
    }
  }
  return null;
}

export type WakeRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult:
    | ((e: {
        resultIndex?: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
      }) => void)
    | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

export type WakeControllerState = "stopped" | "listening" | "cooldown";

export type WakeErrorKind = "fatal" | "transient";

export type WakePhraseOptions = {
  createRecognition: () => WakeRecognitionLike;
  onActivate?: (remainder: string) => void;
  onError?: (kind: WakeErrorKind, detail: string) => void;
  onStateChange?: (state: WakeControllerState) => void;
  /** Atraso de reinício após fim de escuta normal (default 250ms). */
  restartDelayMs?: number;
  /** Silêncio pós-ativação antes de voltar a escutar (default 1200ms). */
  cooldownMs?: number;
  setTimer?: (handler: () => void, timeoutMs: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

const FATAL_ERRORS = new Set(["not-allowed", "service-not-allowed"]);

export class WakePhraseController {
  private recognition: WakeRecognitionLike | null = null;
  private state: WakeControllerState = "stopped";
  private manuallyStopped = false;
  private resultPointer = 0;
  private restartTimer: unknown = null;

  constructor(private readonly options: WakePhraseOptions) {}

  getState(): WakeControllerState {
    return this.state;
  }

  private setState(next: WakeControllerState): void {
    if (this.state === next) return;
    this.state = next;
    this.options.onStateChange?.(next);
  }

  start(): void {
    if (this.state !== "stopped" && this.state !== "cooldown") return;
    this.manuallyStopped = false;
    this.clearScheduledRestart();
    this.spawn();
  }

  stop(): void {
    this.manuallyStopped = true;
    this.clearScheduledRestart();
    const rec = this.recognition;
    this.recognition = null;
    this.setState("stopped");
    if (rec) {
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.stop();
      } catch {
        /* já encerrado pelo navegador */
      }
    }
  }

  dispose(): void {
    this.stop();
    this.options.onActivate = undefined;
    this.options.onError = undefined;
    this.options.onStateChange = undefined;
  }

  private clearScheduledRestart(): void {
    if (this.restartTimer !== null) {
      this.options.clearTimer?.(this.restartTimer);
      if (this.options.clearTimer === undefined && typeof clearTimeout === "function") {
        clearTimeout(this.restartTimer as string | number | undefined);
      }
      this.restartTimer = null;
    }
  }

  private schedule(delayMs: number, task: () => void): void {
    this.clearScheduledRestart();
    if (this.manuallyStopped) return;
    const wrapped = () => {
      this.restartTimer = null;
      if (this.manuallyStopped) return;
      task();
    };
    if (this.options.setTimer) {
      this.restartTimer = this.options.setTimer(wrapped, delayMs);
    } else {
      this.restartTimer = setTimeout(wrapped, delayMs);
    }
  }

  private spawn(): void {
    this.resultPointer = 0;
    const rec = this.options.createRecognition();
    rec.lang = "pt-BR";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (event) => this.handleResult(event);
    rec.onerror = (event) => this.handleError(event);
    rec.onend = () => this.handleEnd();
    this.recognition = rec;
    this.setState("listening");
    try {
      rec.start();
    } catch {
      /* InvalidStateError: já ativo — o onend cuidará do reinício */
    }
  }

  private handleResult(event: Parameters<
    NonNullable<WakeRecognitionLike["onresult"]>
  >[0]): void {
    const results = event.results;
    if (!results) return;
    for (let i = this.resultPointer; i < results.length; i += 1) {
      const result = results[i];
      if (!result) continue;
      const transcript = result[0]?.transcript ?? "";
      this.resultPointer = i + 1;
      if (!transcript.trim()) continue;
      const match = matchWakePhrase(transcript);
      if (!match) continue;
      this.resultPointer = results.length;
      this.enterCooldown();
      this.options.onActivate?.(match.remainder);
      return;
    }
  }

  private enterCooldown(): void {
    this.setState("cooldown");
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.stop();
      } catch {
        /* já encerrado */
      }
    }
    this.schedule(this.options.cooldownMs ?? 1200, () => this.spawn());
  }

  private handleError(event: { error?: string }): void {
    const detail = event.error ?? "unknown";
    if (FATAL_ERRORS.has(detail)) {
      this.manuallyStopped = true;
      this.clearScheduledRestart();
      const rec = this.recognition;
      this.recognition = null;
      this.setState("stopped");
      if (rec) {
        try {
          rec.abort();
        } catch {
          /* já encerrado */
        }
      }
      this.options.onError?.("fatal", detail);
      return;
    }
    this.options.onError?.("transient", detail);
  }

  private handleEnd(): void {
    if (this.manuallyStopped || this.state === "cooldown") return;
    this.recognition = null;
    this.schedule(this.options.restartDelayMs ?? 250, () => this.spawn());
  }
}
