import { describe, expect, it, vi, afterEach } from "vitest";
import {
  GROQ_DAILY_BUDGETS,
  STORE_PRECONDITIONS,
  STORE_SLOTS,
  checkStoreRunPreconditions,
  resolveStoreSlot,
  resolveStoreSlotWithTolerance,
} from "../storeSchedule";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Bot Loja — agenda 09h/14h/19h (America/Sao_Paulo)", () => {
  it("tem 3 slots, 1 bot por vez, modelos Groq por etapa", () => {
    expect(STORE_SLOTS.map((s) => s.id)).toEqual(["triage", "ranking", "closing"]);
    expect(STORE_SLOTS.map((s) => s.hour)).toEqual([9, 14, 19]);
    expect(STORE_SLOTS[0].model).toBe("openai/gpt-oss-20b");
    expect(STORE_SLOTS[1].model).toBe("openai/gpt-oss-120b");
    expect(STORE_SLOTS[2].model).toBe("openai/gpt-oss-120b");
  });

  it("orçamento diário cabe no free Groq (120B 100k, 20B 500k)", () => {
    expect(GROQ_DAILY_BUDGETS["openai/gpt-oss-120b"]).toBe(100_000);
    expect(GROQ_DAILY_BUDGETS["openai/gpt-oss-20b"]).toBe(500_000);
    const total70B = STORE_SLOTS.filter((s) => s.model === "openai/gpt-oss-120b").reduce(
      (acc, s) => acc + s.tokenBudget,
      0
    );
    expect(total70B).toBeLessThanOrEqual(100_000);
    const total8B = STORE_SLOTS.filter((s) => s.model === "openai/gpt-oss-20b").reduce(
      (acc, s) => acc + s.tokenBudget,
      0
    );
    expect(total8B).toBeLessThanOrEqual(500_000);
  });

  it("resolve o slot pela hora local em America/Sao_Paulo", () => {
    // 2026-12-06 09:30 -03 = 12:30 UTC
    expect(resolveStoreSlot(new Date("2026-12-06T12:30:00Z"))?.id).toBe("triage");
    expect(resolveStoreSlot(new Date("2026-12-06T17:05:00Z"))?.id).toBe("ranking");
    expect(resolveStoreSlot(new Date("2026-12-06T22:45:00Z"))?.id).toBe("closing");
    expect(resolveStoreSlot(new Date("2026-12-06T15:00:00Z"))).toBeNull();
  });

  it("tolerância: disparo atrasado até 2h59 ainda roda o slot (2026-12-11)", () => {
    // Horários em America/Sao_Paulo (-03): UTC = SP + 3h.
    expect(resolveStoreSlotWithTolerance(new Date("2026-12-11T12:07:00Z"))?.id).toBe("triage"); // 09:07
    expect(resolveStoreSlotWithTolerance(new Date("2026-12-11T13:30:00Z"))?.id).toBe("triage"); // 10:30
    expect(resolveStoreSlotWithTolerance(new Date("2026-12-11T14:59:00Z"))?.id).toBe("triage"); // 11:59
    expect(resolveStoreSlotWithTolerance(new Date("2026-12-11T15:00:00Z"))).toBeNull(); // 12:00
    expect(resolveStoreSlotWithTolerance(new Date("2026-12-11T19:45:00Z"))?.id).toBe("ranking"); // 16:45
    expect(resolveStoreSlotWithTolerance(new Date("2026-12-12T00:30:00Z"))?.id).toBe("closing"); // 21:30
    expect(resolveStoreSlotWithTolerance(new Date("2026-12-12T01:00:00Z"))).toBeNull(); // 22:00
    // A run #18 (disparo atrasado às 01:57 -03) cai fora: skip, não falha.
    expect(resolveStoreSlotWithTolerance(new Date("2026-12-11T04:57:00Z"))).toBeNull();
  });

  it("recusa rodar sem a confirmação humana das pré-condições", () => {
    vi.stubEnv("PLUTAO_STORE_PRECONDITIONS_OK", "");
    const res = checkStoreRunPreconditions();
    expect(res.ok).toBe(false);
    expect(res.missing).toEqual([...STORE_PRECONDITIONS]);
    expect(res.missing[0]).toContain("PAUSADO ou EXCLUÍDO");
  });

  it("aceita rodar com confirmação explícita ou env", () => {
    expect(checkStoreRunPreconditions({ confirmPreconditions: true }).ok).toBe(true);
    vi.stubEnv("PLUTAO_STORE_PRECONDITIONS_OK", "true");
    expect(checkStoreRunPreconditions().ok).toBe(true);
  });
});
