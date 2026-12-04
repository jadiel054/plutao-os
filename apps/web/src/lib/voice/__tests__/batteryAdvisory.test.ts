import { afterEach, describe, expect, it, vi } from "vitest";
import {
  advisoryMessage,
  CRITICAL_BATTERY_THRESHOLD,
  getBatteryAdvisory,
  LOW_BATTERY_THRESHOLD,
} from "../batteryAdvisory";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("advisoryMessage", () => {
  it("carregando → sem aviso", () => {
    expect(advisoryMessage(0.1, true)).toBeNull();
  });

  it("bateria saudável → sem aviso", () => {
    expect(advisoryMessage(0.9, false)).toBeNull();
  });

  it("bateria baixa → aviso de duração", () => {
    const message = advisoryMessage(LOW_BATTERY_THRESHOLD, false);
    expect(message).toContain("35%");
    expect(message).toContain("bateria");
  });

  it("bateria crítica → aviso de carregador", () => {
    const message = advisoryMessage(CRITICAL_BATTERY_THRESHOLD, false);
    expect(message).toContain("15%");
    expect(message).toContain("carregador");
  });
});

describe("getBatteryAdvisory", () => {
  it("lê a Battery Status API quando disponível", async () => {
    vi.stubGlobal("navigator", {
      getBattery: async () => ({ level: 0.2, charging: false }),
    });
    const advisory = await getBatteryAdvisory();
    expect(advisory.measured).toBe(true);
    expect(advisory.level).toBe(0.2);
    expect(advisory.charging).toBe(false);
    expect(advisory.message).toContain("20%");
    vi.unstubAllGlobals();
  });

  it("carregando não gera aviso mesmo com nível baixo", async () => {
    vi.stubGlobal("navigator", {
      getBattery: async () => ({ level: 0.05, charging: true }),
    });
    const advisory = await getBatteryAdvisory();
    expect(advisory.measured).toBe(true);
    expect(advisory.message).toBeNull();
    vi.unstubAllGlobals();
  });

  it("sem API de bateria entrega aviso estático (nunca bloqueia)", async () => {
    vi.stubGlobal("navigator", {});
    const advisory = await getBatteryAdvisory();
    expect(advisory.measured).toBe(false);
    expect(advisory.message).toContain("bateria");
    vi.unstubAllGlobals();
  });

  it("falha da API cai no aviso estático", async () => {
    vi.stubGlobal("navigator", {
      getBattery: async () => {
        throw new Error("denied");
      },
    });
    const advisory = await getBatteryAdvisory();
    expect(advisory.measured).toBe(false);
    expect(advisory.message).toContain("bateria");
    vi.unstubAllGlobals();
  });
});
