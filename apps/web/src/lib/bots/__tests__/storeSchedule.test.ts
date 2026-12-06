import { describe, expect, it, vi, afterEach } from "vitest";
import {
  GROQ_DAILY_BUDGETS,
  STORE_PRECONDITIONS,
  STORE_SLOTS,
  checkStoreRunPreconditions,
  resolveStoreSlot,
} from "../storeSchedule";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Bot Loja — agenda 09h/14h/19h (America/Sao_Paulo)", () => {
  it("tem 3 slots, 1 bot por vez, modelos Groq por etapa", () => {
    expect(STORE_SLOTS.map((s) => s.id)).toEqual(["triage", "ranking", "closing"]);
    expect(STORE_SLOTS.map((s) => s.hour)).toEqual([9, 14, 19]);
    expect(STORE_SLOTS[0].model).toBe("llama-3.1-8b-instant");
    expect(STORE_SLOTS[1].model).toBe("llama-3.3-70b-versatile");
    expect(STORE_SLOTS[2].model).toBe("llama-3.3-70b-versatile");
  });

  it("orçamento diário cabe no free Groq (70B 100k, 8B 500k)", () => {
    expect(GROQ_DAILY_BUDGETS["llama-3.3-70b-versatile"]).toBe(100_000);
    expect(GROQ_DAILY_BUDGETS["llama-3.1-8b-instant"]).toBe(500_000);
    const total70B = STORE_SLOTS.filter((s) => s.model === "llama-3.3-70b-versatile").reduce(
      (acc, s) => acc + s.tokenBudget,
      0
    );
    expect(total70B).toBeLessThanOrEqual(100_000);
    const total8B = STORE_SLOTS.filter((s) => s.model === "llama-3.1-8b-instant").reduce(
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
