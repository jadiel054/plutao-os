import { describe, expect, it, vi } from "vitest";
import {
  matchWakePhrase,
  normalizeSpeech,
  WakePhraseController,
  type WakeRecognitionLike,
} from "../wakeWord";

function makeRecognition(): WakeRecognitionLike & {
  triggers: {
    result: (transcript: string, isFinal?: boolean) => void;
    error: (error: string) => void;
    end: () => void;
  };
} {
  const rec = {
    lang: "",
    continuous: false,
    interimResults: false,
    start: vi.fn(),
    stop: vi.fn(),
    abort: vi.fn(),
    onresult: null as WakeRecognitionLike["onresult"],
    onerror: null as WakeRecognitionLike["onerror"],
    onend: null as WakeRecognitionLike["onend"],
    triggers: {
      result(transcript: string, isFinal = true) {
        const item = { transcript, isFinal };
        const result = Object.assign([item], { isFinal });
        rec.onresult?.({ results: [result] as never });
      },
      error(error: string) {
        rec.onerror?.({ error });
      },
      end() {
        rec.onend?.();
      },
    },
  };
  return rec;
}

type TimerHarness = {
  timers: Array<() => void>;
  /** Executa e consome o timer agendado mais recente. */
  flush: () => void;
};

function makeController(
  rec: ReturnType<typeof makeRecognition>,
  options: {
    onActivate?: (remainder: string) => void;
    onError?: (kind: string, detail: string) => void;
  } = {}
): { controller: WakePhraseController; timerHarness: TimerHarness } {
  const timers: Array<() => void> = [];
  const timerHarness: TimerHarness = {
    timers,
    flush: () => {
      const last = timers.pop();
      last?.();
    },
  };
  const controller = new WakePhraseController({
    createRecognition: () => rec,
    setTimer: (handler) => {
      timers.push(handler);
      return timers.length - 1;
    },
    clearTimer: (handle) => {
      timers[handle as number] = () => undefined;
    },
    restartDelayMs: 0,
    cooldownMs: 0,
    ...options,
  });
  return { controller, timerHarness };
}

describe("matchWakePhrase", () => {
  it("detecta 'Hey, Nix' com pontuação e maiúsculas", () => {
    expect(matchWakePhrase("Hey, Nix")).toEqual({
      wake: "hey nix",
      remainder: "",
    });
  });

  it("detecta wake phrase acentuada em pt-BR ('Olá, Nix')", () => {
    expect(matchWakePhrase("Olá, Nix, abra o cockpit")).toEqual({
      wake: "ola nix",
      remainder: "abra o cockpit",
    });
  });

  it("detecta 'Plutão' com acento e devolve o comando restante", () => {
    expect(matchWakePhrase("Plutão, resuma minhas missões")).toEqual({
      wake: "plutao",
      remainder: "resuma minhas missões",
    });
  });

  it("ignora menções no meio da frase (só ativa no início)", () => {
    expect(matchWakePhrase("conte algo sobre plutão hoje")).toBeNull();
  });

  it("não confunde palavras que apenas começam igual", () => {
    expect(matchWakePhrase("plutônio é perigoso")).toBeNull();
    expect(matchWakePhrase("nixteca")).toBeNull();
  });

  it("normaliza acentos e caixa", () => {
    expect(normalizeSpeech("PLUTÃO")).toBe("plutao");
    expect(normalizeSpeech("  ÓLA   Nix ")).toBe("ola nix");
  });

  it("aceita transcrições vazias sem falhar", () => {
    expect(matchWakePhrase("")).toBeNull();
    expect(matchWakePhrase("   ")).toBeNull();
  });
});

describe("WakePhraseController", () => {
  it("ativa com o restante do comando e entra em cooldown", () => {
    const rec = makeRecognition();
    const activated: string[] = [];
    const { controller, timerHarness } = makeController(rec, {
      onActivate: (r) => activated.push(r),
    });
    controller.start();
    expect(rec.continuous).toBe(true);
    rec.triggers.result("Plutão, abra as missões");
    expect(activated).toEqual(["abra as missões"]);
    expect(controller.getState()).toBe("cooldown");
    timerHarness.flush();
    expect(controller.getState()).toBe("listening");
    controller.dispose();
  });

  it("não reativa com transcrições sem wake phrase", () => {
    const rec = makeRecognition();
    const activated: string[] = [];
    const { controller } = makeController(rec, {
      onActivate: (r) => activated.push(r),
    });
    controller.start();
    rec.triggers.result("bom dia para todos");
    rec.triggers.result("que horas são");
    expect(activated).toEqual([]);
    expect(controller.getState()).toBe("listening");
    controller.dispose();
  });

  it("reinicia automaticamente após fim normal de escuta", () => {
    const rec = makeRecognition();
    const { controller, timerHarness } = makeController(rec);
    controller.start();
    const startsBefore = (rec.start as ReturnType<typeof vi.fn>).mock.calls.length;
    rec.triggers.end();
    expect(timerHarness.timers.length).toBe(1);
    timerHarness.flush();
    expect((rec.start as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      startsBefore + 1
    );
    expect(controller.getState()).toBe("listening");
    controller.dispose();
  });

  it("para permanentemente em erro de permissão (fail-closed, sem loop)", () => {
    const rec = makeRecognition();
    const errors: Array<[string, string]> = [];
    const { controller, timerHarness } = makeController(rec, {
      onError: (kind, detail) => errors.push([kind, detail]),
    });
    controller.start();
    rec.triggers.error("not-allowed");
    expect(errors).toEqual([["fatal", "not-allowed"]]);
    expect(controller.getState()).toBe("stopped");
    const startsBefore = (rec.start as ReturnType<typeof vi.fn>).mock.calls.length;
    rec.triggers.end();
    timerHarness.flush();
    rec.triggers.error("not-allowed");
    expect((rec.start as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      startsBefore
    );
    controller.dispose();
  });

  it("erros transitórios não encerram a escuta", () => {
    const rec = makeRecognition();
    const errors: Array<[string, string]> = [];
    const { controller } = makeController(rec, {
      onError: (kind, detail) => errors.push([kind, detail]),
    });
    controller.start();
    rec.triggers.error("network");
    expect(errors).toEqual([["transient", "network"]]);
    expect(controller.getState()).toBe("listening");
    controller.dispose();
  });

  it("stop() interrompe reinício programado", () => {
    const rec = makeRecognition();
    const { controller, timerHarness } = makeController(rec);
    controller.start();
    rec.triggers.end();
    controller.stop();
    const timersBefore = timerHarness.timers.length;
    rec.triggers.end();
    timerHarness.flush();
    expect(timerHarness.timers.length).toBeLessThanOrEqual(timersBefore);
    const startsBefore = (rec.start as ReturnType<typeof vi.fn>).mock.calls.length;
    rec.triggers.end();
    timerHarness.flush();
    expect((rec.start as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      startsBefore
    );
    expect(controller.getState()).toBe("stopped");
  });

  it("ativação em cooldown não duplica ativação no mesmo trecho", () => {
    const rec = makeRecognition();
    let activationCount = 0;
    const { controller, timerHarness } = makeController(rec, {
      onActivate: () => {
        activationCount += 1;
      },
    });
    controller.start();
    rec.triggers.result("Plutão");
    expect(activationCount).toBe(1);
    expect(controller.getState()).toBe("cooldown");
    rec.triggers.result("Plutão de novo");
    expect(activationCount).toBe(1);
    timerHarness.flush();
    expect(controller.getState()).toBe("listening");
    controller.dispose();
  });

  it("descarta referência de callback no dispose (sem ativação tardia)", () => {
    const rec = makeRecognition();
    const activated: string[] = [];
    const { controller } = makeController(rec, {
      onActivate: (r) => activated.push(r),
    });
    controller.start();
    controller.dispose();
    rec.triggers.result("Plutão");
    expect(activated).toEqual([]);
  });
});
