import { describe, expect, it, vi } from "vitest";
import { STORE_SLOTS } from "../storeSchedule";
import { runStoreRound, scoreListing, StoreTokenBudget, type StoreListing } from "../storeRun";

const listings: StoreListing[] = [
  { title: "Liquidificador bom", price: 129, sold: 150, rating: 4.9, commissionRate: 0.12, source: "mercado-livre" },
  { title: "Fone baratinho", price: 59, sold: 30, rating: 4.6, commissionRate: 0.05, source: "shopee" },
  { title: "Panela cara", price: 899, sold: 5, rating: 4.2, commissionRate: 0.02, source: "mercado-livre" },
  { title: "Fantasma sem venda", price: 99, sold: 0, rating: 4.0, commissionRate: 0.1, source: "shopee", daysWithoutSale: 9 },
];

const niches = [{ id: "casa-util", label: "Casa útil" }];

describe("Bot Loja — pontuação determinística", () => {
  it("pontua vendidos + avaliação + preço de impulso + comissão, sem achismo", () => {
    const scored = scoreListing(listings[0]);
    expect(scored.score).toBe(40 + 25 + 20 + 15);
    expect(scored.reasons).toContain("avaliação 4.8+");
    expect(scoreListing(listings[2]).score).toBeLessThan(scoreListing(listings[1]).score);
  });
});

describe("Bot Loja — orçamento de tokens", () => {
  it("não deixa gastar além do teto diário do 70B", () => {
    const b = new StoreTokenBudget({ "llama-3.1-8b-instant": 0, "llama-3.3-70b-versatile": 99_000 });
    expect(b.canSpend("llama-3.3-70b-versatile", 4_000)).toBe(false);
    expect(b.canSpend("llama-3.1-8b-instant", 4_000)).toBe(true);
  });
});

describe("Bot Loja — runStoreRound", () => {
  it("triagem: coleta + pontua + descarta 7 dias sem venda, sem chamar modelo", async () => {
    const complete = vi.fn();
    const report = await runStoreRound({
      slot: STORE_SLOTS[0],
      complete,
      collect: async () => listings,
      niches,
      confirmPreconditions: true,
    });
    expect(report.collected).toBe(4);
    expect(report.ranked[0].title).toBe("Liquidificador bom");
    expect(report.dropped).toEqual(["Fantasma sem venda"]);
    expect(complete).not.toHaveBeenCalled();
    expect(report.tokensUsed["llama-3.3-70b-versatile"]).toBe(0);
  });

  it("recusa rodar sem pré-condições confirmadas", async () => {
    await expect(
      runStoreRound({
        slot: STORE_SLOTS[0],
        complete: vi.fn(),
        collect: async () => [],
        niches,
      })
    ).rejects.toThrow("STORE_PRECONDITIONS_NOT_CONFIRMED");
  });

  it("ranking: 429 no 70B cai para o 8B e continua", async () => {
    const err = new Error("rate limited") as Error & { httpStatus?: number };
    err.httpStatus = 429;
    const complete = vi.fn()
      .mockRejectedValueOnce(err)
      .mockResolvedValue({ content: "ranking ok", tokensUsed: 1000 });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => listings.slice(0, 2),
      niches,
      confirmPreconditions: true,
    });
    expect(report.fellBackTo8B).toBe(true);
    expect(report.callsMade).toBeGreaterThanOrEqual(1);
    expect(complete.mock.calls[1][0].model).toBe("llama-3.1-8b-instant");
    expect(report.tokensUsed["llama-3.3-70b-versatile"]).toBe(0);
    expect(report.tokensUsed["llama-3.1-8b-instant"]).toBeGreaterThan(0);
  });

  it("ranking: gera roteiros só para os 2 primeiros", async () => {
    const complete = vi.fn().mockResolvedValue({ content: "roteiro...", tokensUsed: 500 });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => listings.slice(0, 3),
      niches,
      confirmPreconditions: true,
    });
    expect(report.scripts).toHaveLength(2);
    expect(report.scripts[0].product).toBe("Liquidificador bom");
  });
});
