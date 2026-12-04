import { describe, expect, it } from "vitest";
import {
  createVoiceSessionMachine,
  type VoiceSessionEvent,
} from "../voiceSessionState";

function drive(
  events: VoiceSessionEvent[],
  initial?: Parameters<typeof createVoiceSessionMachine>[0]
) {
  const machine = createVoiceSessionMachine(initial);
  const states = [machine.getState()];
  for (const event of events) states.push(machine.dispatch(event));
  return { machine, states };
}

describe("createVoiceSessionMachine", () => {
  it("caminho feliz: idle → connecting → listening → speaking → listening", () => {
    const { states, machine } = drive([
      { type: "start" },
      { type: "connected" },
      { type: "assistant-speech" },
      { type: "assistant-finished" },
    ]);
    expect(states).toEqual([
      "idle",
      "connecting",
      "listening",
      "speaking",
      "listening",
    ]);
    expect(machine.isActive()).toBe(true);
  });

  it("barge-in: fala do usuário durante a resposta volta a escutar", () => {
    const { states } = drive([
      { type: "start" },
      { type: "connected" },
      { type: "assistant-speech" },
      { type: "user-speech" },
    ]);
    expect(states.at(-1)).toBe("listening");
  });

  it("pensando → falando com fala do usuário interrompendo", () => {
    const { states } = drive([
      { type: "start" },
      { type: "connected" },
      { type: "user-speech" },
      { type: "assistant-speech" },
      { type: "interrupted" },
    ]);
    expect(states).toEqual([
      "idle",
      "connecting",
      "listening",
      "thinking",
      "speaking",
      "listening",
    ]);
  });

  it("erro encerra sessão ativa e start reconecta", () => {
    const { machine, states } = drive([
      { type: "start" },
      { type: "connected" },
      { type: "error" },
    ]);
    expect(states.at(-1)).toBe("error");
    expect(machine.isActive()).toBe(false);
    machine.dispatch({ type: "start" });
    expect(machine.getState()).toBe("connecting");
    machine.dispatch({ type: "stop" });
    expect(machine.getState()).toBe("idle");
  });

  it("transições ilegais não alteram o estado (fail-closed)", () => {
    const machine = createVoiceSessionMachine();
    expect(machine.dispatch({ type: "connected" })).toBe("idle");
    expect(machine.dispatch({ type: "user-speech" })).toBe("idle");
    expect(machine.dispatch({ type: "assistant-speech" })).toBe("idle");
    expect(machine.getState()).toBe("idle");

    const driven = drive([{ type: "start" }]).machine;
    expect(driven.dispatch({ type: "assistant-speech" })).toBe("connecting");
    expect(driven.getState()).toBe("connecting");
  });

  it("stop encerra a partir de qualquer estado ativo", () => {
    for (const pre of [
      [{ type: "start" }] as VoiceSessionEvent[],
      [
        { type: "start" },
        { type: "connected" },
      ] as VoiceSessionEvent[],
      [
        { type: "start" },
        { type: "connected" },
        { type: "assistant-speech" },
      ] as VoiceSessionEvent[],
    ]) {
      const machine = createVoiceSessionMachine();
      pre.forEach((e) => machine.dispatch(e));
      machine.dispatch({ type: "stop" });
      expect(machine.getState()).toBe("idle");
    }
  });

  it("reset volta ao idle de onde quer que esteja", () => {
    const machine = createVoiceSessionMachine();
    machine.dispatch({ type: "start" });
    machine.dispatch({ type: "connected" });
    machine.dispatch({ type: "assistant-speech" });
    machine.reset();
    expect(machine.getState()).toBe("idle");
    expect(machine.isActive()).toBe(false);
  });
});
