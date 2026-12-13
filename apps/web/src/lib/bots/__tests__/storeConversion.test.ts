import { describe, expect, it } from "vitest";
import {
  buildLearningSignals,
  formatBRL,
  parseMoneyToCents,
  parseStoreConversionBody,
  priceBand,
  recentConversionSummary,
  storeProductLearningKey,
  suggestMandateCap,
  summarizeConversionByTag,
  validateStoreConversionInput,
  type StoreConversionEntry,
} from "../storeConversionView";
import { runStoreRound, scoreListing, type StoreListing } from "../storeRun";
import { STORE_SLOTS } from "../storeSchedule";
import { buildStoreChatSystemPrompt } from "../storeChatContext";

const NOW = new Date("2026-12-20T15:00:00-03:00");

function entry(partial: Partial<StoreConversionEntry>): StoreConversionEntry {
  return {
    id: "e1",
    tag: "plutao-20261213-ranking",
    channel: "geral",
    periodStart: "2026-12-13",
    periodEnd: "2026-12-19",
    clicks: 40,
    orders: 2,
    commissionCents: 1234,
    note: null,
    createdAt: "2026-12-20T12:00:00.000Z",
    updatedAt: "2026-12-20T12:00:00.000Z",
    ...partial,
  };
}

describe("F6 — validação do lançamento", () => {
  it("aceita lançamento válido e converte comissão pt-BR para centavos", () => {
    const result = validateStoreConversionInput(
      {
        tag: " plutao-20261213-ranking ",
        channel: "instagram",
        periodStart: "2026-12-13",
        periodEnd: "2026-12-19",
        clicks: 40,
        orders: 2,
        commissionReais: "12,34",
      },
      NOW
    );
    expect(result).toEqual({
      ok: true,
      input: {
        tag: "plutao-20261213-ranking",
        channel: "instagram",
        periodStart: "2026-12-13",
        periodEnd: "2026-12-19",
        clicks: 40,
        orders: 2,
        commissionCents: 1234,
        note: null,
      },
    });
  });

  it("recusa etiqueta vazia/com espaço, período invertido e fim no futuro", () => {
    const base = {
      tag: "plutao-20261213-ranking",
      periodStart: "2026-12-13",
      periodEnd: "2026-12-19",
      clicks: 1,
      orders: 0,
      commissionReais: "0",
    };
    expect(validateStoreConversionInput({ ...base, tag: "  " }, NOW).ok).toBe(false);
    expect(validateStoreConversionInput({ ...base, tag: "com espaço" }, NOW).ok).toBe(false);
    expect(
      validateStoreConversionInput(
        { ...base, periodStart: "2026-12-19", periodEnd: "2026-12-13" },
        NOW
      ).ok
    ).toBe(false);
    expect(
      validateStoreConversionInput({ ...base, periodEnd: "2026-12-25" }, NOW).ok
    ).toBe(false);
  });

  it("recusa comissão sem pedido e números não inteiros", () => {
    const base = {
      tag: "plutao-20261213-ranking",
      periodStart: "2026-12-13",
      periodEnd: "2026-12-19",
      clicks: 10,
      orders: 0,
      commissionReais: "5,00",
    };
    const commissionWithoutOrder = validateStoreConversionInput(base, NOW);
    expect(commissionWithoutOrder.ok).toBe(false);
    if (!commissionWithoutOrder.ok) {
      expect(commissionWithoutOrder.error).toContain("Comissão sem pedido");
    }
    expect(validateStoreConversionInput({ ...base, clicks: 1.5, commissionReais: "0" }, NOW).ok).toBe(false);
    expect(validateStoreConversionInput({ ...base, clicks: -1, commissionReais: "0" }, NOW).ok).toBe(false);
  });

  it("parseMoneyToCents cobre formatos pt-BR e rejeita lixo", () => {
    expect(parseMoneyToCents("1.234,56")).toBe(123456);
    expect(parseMoneyToCents("R$ 12,34")).toBe(1234);
    expect(parseMoneyToCents("12.34")).toBe(1234);
    expect(parseMoneyToCents(0)).toBe(0);
    expect(parseMoneyToCents("abc")).toBeNull();
    expect(parseMoneyToCents(-5)).toBeNull();
    expect(formatBRL(1234)).toContain("12,34");
  });
});

describe("F6 — resumos do livro", () => {
  it("agrupa por etiqueta e resume a semana sem inventar zero", () => {
    const entries = [
      entry({ id: "a" }),
      entry({ id: "b", channel: "instagram", clicks: 10, orders: 1, commissionCents: 500 }),
      entry({
        id: "c",
        tag: "plutao-20261206-ranking",
        periodStart: "2026-12-06",
        periodEnd: "2026-12-12",
        clicks: 5,
        orders: 0,
        commissionCents: 0,
      }),
    ];
    const byTag = summarizeConversionByTag(entries);
    expect(byTag[0].tag).toBe("plutao-20261213-ranking");
    expect(byTag[0].orders).toBe(3);
    expect(byTag[0].commissionCents).toBe(1734);

    const recent = recentConversionSummary(entries, NOW);
    expect(recent.entries).toBe(2);
    expect(recent.orders).toBe(3);
    expect(recent.bestTag).toBe("plutao-20261213-ranking");

    const empty = recentConversionSummary([], NOW);
    expect(empty.entries).toBe(0);
    expect(empty.bestTag).toBeNull();
  });

  it("parser defensivo do payload degrada sem quebrar", () => {
    expect(parseStoreConversionBody(null)).toEqual({
      tableExists: false,
      entries: [],
      knownTags: [],
    });
    const parsed = parseStoreConversionBody({
      tableExists: true,
      entries: [entry({}), { lixo: true }],
      knownTags: [
        {
          tag: "plutao-20261213-ranking",
          slot: "ranking",
          runCreatedAt: "2026-12-13T17:00:00.000Z",
          products: [{ title: "Air fryer", price: 199 }],
          publications: { instagram: 1, youtube: 0 },
        },
      ],
    });
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.knownTags[0].publications.instagram).toBe(1);
  });
});

describe("F6 — aprendizado no ranking", () => {
  const tagProducts = [
    {
      tag: "plutao-20261213-ranking",
      products: [
        {
          externalId: "MLB1",
          title: "Air fryer 5L",
          price: 189,
          announcedAt: "2026-12-13T17:00:00.000Z",
        },
      ],
    },
    {
      tag: "plutao-20261210-ranking",
      products: [
        {
          externalId: "MLB2",
          title: "Produto parado",
          price: 79,
          announcedAt: "2026-12-10T17:00:00.000Z",
        },
      ],
    },
  ];

  it("sem lançamento, sinais vazios e score idêntico ao anterior", () => {
    const signals = buildLearningSignals([], tagProducts);
    expect(signals.entriesCount).toBe(0);
    const listing: StoreListing = {
      title: "Air fryer 5L",
      price: 189,
      sold: 10,
      source: "mercado-livre",
      externalId: "MLB1",
    };
    expect(scoreListing(listing, signals).score).toBe(scoreListing(listing).score);
    expect(scoreListing(listing, signals).reasons).toEqual(scoreListing(listing).reasons);
  });

  it("produto que vendeu pelo link sobe com motivo; faixa que converteu também", () => {
    const signals = buildLearningSignals([entry({})], tagProducts);
    const sold = scoreListing(
      { title: "Air fryer 5L", price: 189, sold: 0, source: "mercado-livre", externalId: "MLB1" },
      signals
    );
    expect(sold.reasons.some((reason) => reason.includes("já vendeu pelo seu link"))).toBe(true);

    const sameBand = scoreListing(
      { title: "Outro produto", price: 150, sold: 0, source: "mercado-livre", externalId: "MLB9" },
      signals
    );
    expect(
      sameBand.reasons.some((reason) => reason.includes("faixa de preço que já converteu"))
    ).toBe(true);
    expect(sameBand.score).toBeGreaterThan(
      scoreListing({ title: "Outro produto", price: 150, sold: 0, source: "mercado-livre" }).score
    );
  });

  it("7 dias sem venda com lançamento vira daysWithoutSale real e sai da rodada", async () => {
    const staleEntry = entry({
      id: "stale",
      tag: "plutao-20261210-ranking",
      periodStart: "2026-12-10",
      periodEnd: "2026-12-19",
      clicks: 30,
      orders: 0,
      commissionCents: 0,
    });
    const signals = buildLearningSignals([staleEntry], tagProducts);
    const key = storeProductLearningKey({ externalId: "MLB2", title: "Produto parado" });
    expect(signals.staleProducts[key]?.daysWithoutSale).toBe(9);

    const slot = STORE_SLOTS.find((s) => s.id === "triage")!;
    const report = await runStoreRound({
      slot,
      niches: [{ id: "casa-util", label: "Casa útil" }],
      confirmPreconditions: true,
      learning: signals,
      complete: async () => ({ content: "ok", tokensUsed: 1 }),
      collect: async () => [
        { title: "Produto parado", price: 79, sold: 0, source: "mercado-livre", externalId: "MLB2" },
        { title: "Produto vivo", price: 99, sold: 50, rating: 4.9, source: "mercado-livre" },
      ],
    });
    expect(report.dropped).toContain("Produto parado");
    expect(report.ranked.map((item) => item.title)).toEqual(["Produto vivo"]);
    expect(report.learningEntries).toBe(1);
  });

  it("etiqueta sem lançamento não pune produto (ausência não é zero)", () => {
    const signals = buildLearningSignals([entry({})], tagProducts);
    const key = storeProductLearningKey({ externalId: "MLB2", title: "Produto parado" });
    expect(signals.staleProducts[key]).toBeUndefined();
    expect(priceBand(189)).toBe("99-199");
  });
});

describe("F6 — revisão de mandato com evidência", () => {
  const base = { channelLabel: "Instagram", currentCap: 3, maxCap: 10, publishedCount: 5 };

  it("sem lançamento do canal: sem-dados, teto intacto", () => {
    const suggestion = suggestMandateCap({
      ...base,
      conversion: { clicks: 0, orders: 0, commissionCents: 0, entries: 0 },
    });
    expect(suggestion.action).toBe("sem-dados");
    expect(suggestion.suggestedCap).toBe(3);
  });

  it("converteu: sugere subir; muito clique sem pedido: sugere descer", () => {
    expect(
      suggestMandateCap({
        ...base,
        conversion: { clicks: 80, orders: 4, commissionCents: 5000, entries: 2 },
      }).action
    ).toBe("subir");
    const down = suggestMandateCap({
      ...base,
      conversion: { clicks: 120, orders: 0, commissionCents: 0, entries: 2 },
    });
    expect(down.action).toBe("descer");
    expect(down.suggestedCap).toBe(2);
    expect(
      suggestMandateCap({
        ...base,
        conversion: { clicks: 10, orders: 1, commissionCents: 300, entries: 1 },
      }).action
    ).toBe("manter");
  });
});

describe("F6 — chat responde com o livro, sem inventar", () => {
  const promptInput = {
    nowIso: NOW.toISOString(),
    recentRuns: [],
    queue: { approved: 0, ready: 0, pending: 0, videoPosted: 0 },
    pendingRequests: 0,
  };

  it("sem lançamento, o prompt manda dizer que não sabe (nunca zero inventado)", () => {
    const prompt = buildStoreChatSystemPrompt({
      ...promptInput,
      conversion: {
        tableExists: true,
        totalClicks: 0,
        totalOrders: 0,
        totalCommission: "R$ 0,00",
        totalEntries: 0,
        recentClicks: 0,
        recentOrders: 0,
        recentCommission: "R$ 0,00",
        recentEntries: 0,
        bestTag: null,
        bestTagOrders: 0,
        bestTagCommission: "R$ 0,00",
      },
    });
    expect(prompt).toContain("NENHUM lançamento ainda");
    expect(prompt).toContain("nunca responda zero como se fosse dado");
  });

  it("com lançamento, o prompt carrega os números reais e a melhor etiqueta", () => {
    const prompt = buildStoreChatSystemPrompt({
      ...promptInput,
      conversion: {
        tableExists: true,
        totalClicks: 50,
        totalOrders: 3,
        totalCommission: "R$ 17,34",
        totalEntries: 2,
        recentClicks: 50,
        recentOrders: 3,
        recentCommission: "R$ 17,34",
        recentEntries: 2,
        bestTag: "plutao-20261213-ranking",
        bestTagOrders: 3,
        bestTagCommission: "R$ 17,34",
      },
    });
    expect(prompt).toContain("50 clique(s), 3 pedido(s)");
    expect(prompt).toContain("Etiqueta que mais converteu: plutao-20261213-ranking");
  });
});
