import { describe, expect, it, vi } from "vitest";
import { STORE_SLOTS } from "../storeSchedule";
import {
  normalizeCaption,
  runStoreRound,
  scoreListing,
  splitScriptAndCaption,
  StoreTokenBudget,
  type StoreListing,
} from "../storeRun";

const listings: StoreListing[] = [
  { title: "Liquidificador bom", price: 129, sold: 150, rating: 4.9, commissionRate: 0.12, source: "mercado-livre" },
  { title: "Fone baratinho", price: 59, sold: 30, rating: 4.6, commissionRate: 0.05, source: "shopee" },
  { title: "Panela cara", price: 899, sold: 5, rating: 4.2, commissionRate: 0.02, source: "mercado-livre" },
  { title: "Fantasma sem venda", price: 99, sold: 0, rating: 4.0, commissionRate: 0.1, source: "shopee", daysWithoutSale: 9 },
];

const niches = [{ id: "casa-util", label: "Casa útil" }];

// 6 produtos ativos (nenhum descartado): o top 5 do ranking sai daqui.
const sixListings: StoreListing[] = [
  { title: "Liquidificador bom", price: 129, sold: 150, rating: 4.9, commissionRate: 0.12, source: "mercado-livre" },
  { title: "Air fryer", price: 199, sold: 200, rating: 4.9, commissionRate: 0.1, source: "mercado-livre" },
  { title: "Fone baratinho", price: 59, sold: 30, rating: 4.6, commissionRate: 0.05, source: "shopee" },
  { title: "Cafeteira", price: 149, sold: 80, rating: 4.7, commissionRate: 0.08, source: "mercado-livre" },
  { title: "Aspirador", price: 179, sold: 60, rating: 4.6, commissionRate: 0.07, source: "shopee" },
  { title: "Panela cara", price: 899, sold: 5, rating: 4.2, commissionRate: 0.02, source: "mercado-livre" },
];

describe("Bot Loja — pontuação determinística", () => {
  it("pontua vendidos + avaliação + preço de impulso + comissão, sem achismo", () => {
    const scored = scoreListing(listings[0]);
    expect(scored.score).toBe(40 + 25 + 20 + 15);
    expect(scored.reasons).toContain("avaliação 4.8+");
    expect(scoreListing(listings[2]).score).toBeLessThan(scoreListing(listings[1]).score);
  });
});

describe("Bot Loja — orçamento de tokens", () => {
  it("não deixa gastar além do teto diário do 120B", () => {
    const b = new StoreTokenBudget({ "openai/gpt-oss-20b": 0, "openai/gpt-oss-120b": 99_000 });
    expect(b.canSpend("openai/gpt-oss-120b", 4_000)).toBe(false);
    expect(b.canSpend("openai/gpt-oss-20b", 4_000)).toBe(true);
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
    expect(report.tokensUsed["openai/gpt-oss-120b"]).toBe(0);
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

  it("ranking: 429 no 120B cai para o 20B e continua", async () => {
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
    expect(complete.mock.calls[1][0].model).toBe("openai/gpt-oss-20b");
    expect(report.tokensUsed["openai/gpt-oss-120b"]).toBe(0);
    expect(report.tokensUsed["openai/gpt-oss-20b"]).toBeGreaterThan(0);
  });

  it("ranking: gera 1 roteiro por produto do top 5", async () => {
    const complete = vi.fn().mockResolvedValue({ content: "roteiro...", tokensUsed: 500 });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => sixListings,
      niches,
      confirmPreconditions: true,
    });
    expect(report.scripts).toHaveLength(5);
    expect(report.scripts.map((s) => s.product)).toEqual([
      "Liquidificador bom",
      "Air fryer",
      "Fone baratinho",
      "Cafeteira",
      "Aspirador",
    ]);
    expect(report.scriptFailures).toEqual([]);
    expect(report.callsMade).toBe(6); // 1 ranking + 5 roteiros
  });

  it("ranking: roteiro longo não é cortado em 2000 caracteres (run #16)", async () => {
    const longScript = "x".repeat(3000);
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: "ranking ok", tokensUsed: 100 })
      .mockResolvedValue({ content: longScript, tokensUsed: 900 });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => listings.slice(0, 3),
      niches,
      confirmPreconditions: true,
    });
    expect(report.scripts).toHaveLength(3);
    expect(report.scripts[0].script).toHaveLength(3000);
  });

  it("ranking: falha de roteiro no meio não zera os outros e é registrada", async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: "ranking ok", tokensUsed: 100 })
      .mockResolvedValueOnce({ content: "roteiro 1", tokensUsed: 100 })
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue({ content: "roteiro...", tokensUsed: 100 });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => sixListings,
      niches,
      confirmPreconditions: true,
    });
    expect(report.scripts).toHaveLength(4);
    expect(report.scriptFailures).toEqual(["Air fryer"]);
    expect(report.callsMade).toBe(5); // 1 ranking + 4 roteiros ok (a falha não conta)
  });

  it("ranking: conteúdo vazio não vira roteiro vazio", async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: "ranking ok", tokensUsed: 100 })
      .mockResolvedValue({ content: "   ", tokensUsed: 100 });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => listings.slice(0, 3),
      niches,
      confirmPreconditions: true,
    });
    expect(report.scripts).toHaveLength(0);
    expect(report.scriptFailures).toHaveLength(3);
    expect(report.callsMade).toBe(1); // só o ranking; os roteiros vazios não contam
  });
});

describe("F1 executor — legenda estruturada junto do roteiro", () => {
  it("separa roteiro e legenda pelo marcador; sem marcador, tudo é roteiro", () => {
    expect(splitScriptAndCaption("gancho...\n---LEGENDA---\nOlha isso! #casa")).toEqual({
      script: "gancho...",
      caption: "Olha isso! #casa",
    });
    expect(splitScriptAndCaption("só roteiro")).toEqual({ script: "só roteiro" });
    expect(splitScriptAndCaption("roteiro\n---LEGENDA---\n  ")).toEqual({
      script: "roteiro",
    });
  });

  it("normaliza legenda: #publi garantido e preço com data, mesmo se o modelo esquecer", () => {
    const caption = normalizeCaption(
      "Achadinho de cozinha! #casautil",
      { price: 76 },
      new Date("2026-12-12T17:00:00.000Z")
    );
    expect(caption).toContain("#publi");
    expect(caption).toContain("Preço em 12/12/2026: R$");
    expect(caption).toContain("76,00");
    const already = normalizeCaption("Oi #publi #casa", { price: 10 });
    expect(already.match(/#publi/g)).toHaveLength(1);
  });

  it("ranking: legenda vem junto do roteiro na mesma chamada", async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: "ranking ok", tokensUsed: 100 })
      .mockResolvedValue({
        content: "Gancho forte!\n---LEGENDA---\nVocê precisa ver isso #achadinhos",
        tokensUsed: 500,
      });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => listings.slice(0, 3),
      niches,
      confirmPreconditions: true,
    });
    expect(report.scripts).toHaveLength(3);
    expect(report.scripts[0].script).toBe("Gancho forte!");
    expect(report.scripts[0].caption).toContain("#publi");
    expect(report.scripts[0].caption).toContain("Preço em ");
    expect(report.captionFailures).toEqual([]);
    expect(report.callsMade).toBe(4); // 1 ranking + 3 roteiros (legenda não é chamada extra)
  });

  it("ranking: sem seção de legenda, roteiro fica e a falha é registrada", async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ content: "ranking ok", tokensUsed: 100 })
      .mockResolvedValue({ content: "roteiro sem legenda", tokensUsed: 500 });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => listings.slice(0, 3),
      niches,
      confirmPreconditions: true,
    });
    expect(report.scripts).toHaveLength(3);
    expect(report.scripts[0].caption).toBeUndefined();
    expect(report.captionFailures).toHaveLength(3);
    expect(report.scriptFailures).toEqual([]);
  });
});
