import { describe, expect, it } from "vitest";
import type { StoreActivityEventRecord } from "../storeActivity";
import {
  buildStoreChatSystemPrompt,
  buildWorkCards,
  nextStoreSlotLabel,
  summarizeStoreQueue,
  summarizeStoreRuns,
} from "../storeChatContext";
import type { StoreRunRecord } from "../storeRunHistoryView";

function makeRun(overrides: Partial<StoreRunRecord> = {}): StoreRunRecord {
  return {
    id: "run-1",
    slot: "ranking",
    ok: true,
    error: null,
    collected: 80,
    ranked: [
      {
        title: "Air fryer 5L",
        price: 299,
        score: 9,
        reasons: [],
        url: "https://produto.mercadolivre.com.br/MLB-1",
      },
      {
        title: "Fone bluetooth",
        price: 89,
        score: 8,
        reasons: [],
        url: "https://produto.mercadolivre.com.br/MLB-2",
      },
    ],
    scripts: [{ product: "Air fryer 5L", script: "roteiro" }],
    scriptFailures: [],
    dropped: [],
    tokensUsed: {},
    callsMade: 1,
    fellBack: false,
    budgetExhausted: false,
    note: null,
    diagnostics: [],
    browserSession: null,
    itemStatus: {
      "https://produto.mercadolivre.com.br/MLB-1": {
        chosen: true,
        affiliateLink: "https://mercadolivre.com/sec/abc",
        videoPosted: true,
        scriptUsed: false,
        executionState: "approved",
        tag: "plutao-20261212-ranking",
      },
    },
    createdAt: "2026-12-12T17:38:00.000Z",
    ...overrides,
  };
}

describe("summarizeStoreRuns / summarizeStoreQueue", () => {
  it("resume rodada com top 1 e contagens", () => {
    const [summary] = summarizeStoreRuns([makeRun()]);
    expect(summary.slotLabel).toContain("Ranking");
    expect(summary.collected).toBe(80);
    expect(summary.rankedCount).toBe(2);
    expect(summary.scriptsCount).toBe(1);
    expect(summary.topTitle).toBe("Air fryer 5L");
  });

  it("fila: aprovado+link = pronto; sem status = pendente", () => {
    expect(summarizeStoreQueue(makeRun())).toEqual({
      approved: 1,
      ready: 1,
      pending: 1,
      videoPosted: 1,
    });
    expect(summarizeStoreQueue(null)).toEqual({
      approved: 0,
      ready: 0,
      pending: 0,
      videoPosted: 0,
    });
  });
});

describe("nextStoreSlotLabel", () => {
  it("antes das 9h SP → triagem hoje; depois das 19h → triagem amanhã", () => {
    // 11:00Z = 08:00 em America/Sao_Paulo (UTC-3).
    expect(nextStoreSlotLabel(new Date("2026-12-12T11:00:00.000Z"))).toContain("hoje às 9h");
    // 15:00Z = 12:00 SP → ranking 14h hoje.
    expect(nextStoreSlotLabel(new Date("2026-12-12T15:00:00.000Z"))).toContain("hoje às 14h");
    // 23:30Z = 20:30 SP → triagem amanhã.
    expect(nextStoreSlotLabel(new Date("2026-12-12T23:30:00.000Z"))).toContain("amanhã às 9h");
  });
});

describe("buildStoreChatSystemPrompt", () => {
  it("inclui persona, estado real, fila e regras de honestidade", () => {
    const prompt = buildStoreChatSystemPrompt({
      nowIso: "2026-12-12T23:14:00.000Z",
      nextSlotLabel: "Triagem (9h), amanhã às 9h",
      recentRuns: summarizeStoreRuns([
        makeRun(),
        makeRun({ id: "run-0", slot: "triage", ok: false, error: "GROQ 429", ranked: [], scripts: [], collected: 0 }),
      ]),
      queue: summarizeStoreQueue(makeRun()),
      pendingRequests: 1,
    });
    expect(prompt).toContain("Bot Loja");
    expect(prompt).toContain("Air fryer 5L");
    expect(prompt).toContain("coletou 80");
    expect(prompt).toContain("FALHOU (GROQ 429)");
    expect(prompt).toContain("1 aprovado(s), 1 pronto(s)");
    expect(prompt).toContain("amanhã às 9h");
    expect(prompt).toContain("NUNCA invente venda");
    expect(prompt).toContain("Não prometa geração automática de link de afiliado");
  });

  it("sem rodadas: diz que não há histórico, sem inventar", () => {
    const prompt = buildStoreChatSystemPrompt({
      nowIso: "2026-12-12T23:14:00.000Z",
      recentRuns: [],
      queue: { approved: 0, ready: 0, pending: 0, videoPosted: 0 },
      pendingRequests: 0,
    });
    expect(prompt).toContain("nenhuma rodada gravada");
  });
});

function makeEvent(
  overrides: Partial<StoreActivityEventRecord> = {}
): StoreActivityEventRecord {
  return {
    id: "ev-1",
    runKey: "2026-12-12-ranking",
    slot: "ranking",
    kind: "round_started",
    title: "Rodada iniciada",
    detail: {},
    createdAt: "2026-12-12T17:00:00.000Z",
    screenshotDataUrl: null,
    ...overrides,
  };
}

describe("buildWorkCards", () => {
  it("sem eventos → sem cards", () => {
    expect(buildWorkCards([])).toEqual([]);
  });

  it("rodada concluída: done, resumo por contagens, screenshot mais recente", () => {
    const cards = buildWorkCards([
      makeEvent(),
      makeEvent({ id: "ev-2", kind: "niche_collected", createdAt: "2026-12-12T17:01:00.000Z" }),
      makeEvent({ id: "ev-3", kind: "niche_collected", createdAt: "2026-12-12T17:02:00.000Z" }),
      makeEvent({ id: "ev-4", kind: "ranking_ready", createdAt: "2026-12-12T17:03:00.000Z" }),
      makeEvent({ id: "ev-5", kind: "script_generated", createdAt: "2026-12-12T17:04:00.000Z" }),
      makeEvent({
        id: "ev-6",
        kind: "screenshot",
        createdAt: "2026-12-12T17:05:00.000Z",
        screenshotDataUrl: "data:image/png;base64,AAA",
      }),
      makeEvent({ id: "ev-7", kind: "round_finished", createdAt: "2026-12-12T17:06:00.000Z" }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      runKey: "2026-12-12-ranking",
      slot: "ranking",
      status: "done",
      startedAt: "2026-12-12T17:00:00.000Z",
      finishedAt: "2026-12-12T17:06:00.000Z",
      screenshotDataUrl: "data:image/png;base64,AAA",
    });
    expect(cards[0].summary).toContain("2 nicho(s) coletado(s)");
    expect(cards[0].summary).toContain("ranking pronto");
    expect(cards[0].summary).toContain("1 roteiro(s)");
  });

  it("sem evento terminal → running; falha → failed com detalhe", () => {
    const running = buildWorkCards([makeEvent()]);
    expect(running[0].status).toBe("running");
    expect(running[0].finishedAt).toBeNull();

    const failed = buildWorkCards([
      makeEvent(),
      makeEvent({
        id: "ev-2",
        kind: "round_failed",
        detail: { message: "scraper fora do ar" },
        createdAt: "2026-12-12T17:10:00.000Z",
      }),
    ]);
    expect(failed[0].status).toBe("failed");
    expect(failed[0].summary).toContain("scraper fora do ar");
  });

  it("agrupa por runKey e ordena mais recente primeiro", () => {
    const cards = buildWorkCards([
      makeEvent({ runKey: "a", slot: "triage", createdAt: "2026-12-12T12:00:00.000Z" }),
      makeEvent({
        runKey: "a",
        slot: "triage",
        kind: "round_skipped",
        createdAt: "2026-12-12T12:01:00.000Z",
      }),
      makeEvent({ runKey: "b", slot: "closing", createdAt: "2026-12-12T22:00:00.000Z" }),
    ]);
    expect(cards.map((c) => c.runKey)).toEqual(["b", "a"]);
    expect(cards[1].status).toBe("done");
  });
});
