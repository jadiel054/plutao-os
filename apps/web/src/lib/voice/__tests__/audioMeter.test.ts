import { describe, expect, it } from "vitest";
import {
  classifyEnergy,
  rmsFromTimeDomain,
  SpeechMonitor,
} from "../audioMeter";

describe("rmsFromTimeDomain", () => {
  it("silêncio perfeito → 0", () => {
    expect(rmsFromTimeDomain(new Float32Array(128))).toBe(0);
  });

  it("onda de amplitude constante 0.5 → RMS 0.5", () => {
    const data = new Float32Array(64).fill(0.5);
    expect(rmsFromTimeDomain(data)).toBeCloseTo(0.5, 5);
  });

  it("alterna ±1 → RMS 1", () => {
    const data = new Float32Array(8);
    for (let i = 0; i < 8; i += 1) data[i] = i % 2 === 0 ? 1 : -1;
    expect(rmsFromTimeDomain(data)).toBeCloseTo(1, 5);
  });

  it("amostras vazias → 0 (sem lançar)", () => {
    expect(rmsFromTimeDomain(new Float32Array(0))).toBe(0);
  });
});

describe("classifyEnergy", () => {
  it("classifica silêncio e voz pelo limiar padrão", () => {
    expect(classifyEnergy(0)).toBe("silence");
    expect(classifyEnergy(0.01)).toBe("silence");
    expect(classifyEnergy(0.05)).toBe("voice");
  });

  it("limiar customizado é respeitado", () => {
    expect(classifyEnergy(0.03, { speakingRms: 0.04 })).toBe("silence");
    expect(classifyEnergy(0.05, { speakingRms: 0.04 })).toBe("voice");
  });

  it("valores inválidos são tratados como silêncio", () => {
    expect(classifyEnergy(Number.NaN)).toBe("silence");
    expect(classifyEnergy(-1)).toBe("silence");
  });
});

describe("SpeechMonitor", () => {
  type FakeAnalyser = {
    fftSize: number;
    samples: Float32Array;
    getFloatTimeDomainData(array: Float32Array): void;
  };

  function makeAnalyser(): FakeAnalyser {
    return {
      fftSize: 128,
      samples: new Float32Array(128),
      getFloatTimeDomainData(array: Float32Array) {
        array.set(this.samples);
      },
    };
  }

  function makeMonitor(analyser: FakeAnalyser | null, options = {}) {
    const events: string[] = [];
    const pollCbs: Array<() => void> = [];
    const monitor = new SpeechMonitor(() => analyser, {
      onVoiceStart: () => events.push("start"),
      onVoiceEnd: () => events.push("end"),
      setTimer: (handler) => {
        pollCbs.push(handler);
        return pollCbs.length - 1;
      },
      clearTimer: (handle) => {
        pollCbs[handle as number] = () => undefined;
      },
      ...options,
    });
    return { monitor, events, tick: () => pollCbs.forEach((cb) => cb()) };
  }

  it("sem AnalyserNode o monitor fica inativo (fail-closed)", () => {
    const { monitor, events } = makeMonitor(null);
    monitor.start();
    expect(monitor.isActive()).toBe(false);
    expect(events).toEqual([]);
    monitor.stop();
  });

  it("detecta início e fim de fala a partir da energia", () => {
    const analyser = makeAnalyser();
    const { monitor, events, tick } = makeMonitor(analyser);
    monitor.start();
    expect(monitor.isActive()).toBe(true);

    analyser.samples.fill(0.4);
    tick();
    expect(events).toEqual(["start"]);
    expect(monitor.isSpeaking()).toBe(true);

    analyser.samples.fill(0);
    tick();
    expect(events).toEqual(["start", "end"]);
    expect(monitor.isSpeaking()).toBe(false);
    monitor.stop();
  });

  it("não repete o evento de início enquanto a fala continua", () => {
    const analyser = makeAnalyser();
    const { monitor, events, tick } = makeMonitor(analyser);
    monitor.start();
    analyser.samples.fill(0.5);
    tick();
    tick();
    tick();
    expect(events).toEqual(["start"]);
    monitor.stop();
  });

  it("stop com fala em curso dispara onVoiceEnd (sem deixar estado preso)", () => {
    const analyser = makeAnalyser();
    const { monitor, events, tick } = makeMonitor(analyser);
    monitor.start();
    analyser.samples.fill(0.5);
    tick();
    monitor.stop();
    expect(events).toEqual(["start", "end"]);
    expect(monitor.isSpeaking()).toBe(false);
  });
});
