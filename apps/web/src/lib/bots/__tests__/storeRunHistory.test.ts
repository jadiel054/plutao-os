import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storeRuns } from "@plutao/db";

/**
 * Painel do Bot Loja (migration 0048): mapeamento relatório → linha,
 * persistência best-effort (falha não derruba a rodada), leitura honesta
 * sem tabela, status por produto e disparo manual.
 */

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  runs: [] as Row[],
  requests: [] as Row[],
  failWith: null as Error | null,
}));

vi.mock("@/lib/db", () => ({
  getDb: () => {
    if (state.failWith) throw state.failWith;
    return {
      insert: (table: unknown) => ({
        values: (row: Row) => ({
          returning: async () => {
            const target = table === storeRuns ? state.runs : state.requests;
            const inserted = {
              id: `id-${target.length + 1}`,
              createdAt: new Date("2026-12-11T17:00:00.000Z"),
              consumedAt: null,
              itemStatus: {},
              ...row,
            };
            target.push(inserted);
            return [inserted];
          },
        }),
      }),
      select: () => ({
        from: (table: unknown) => {
          const target = table === storeRuns ? state.runs : state.requests;
          return {
            orderBy: () => ({
              limit: async (n: number) => target.slice(0, n),
            }),
            where: () => ({
              limit: async (n: number) => target.slice(0, n),
              orderBy: () => ({
                limit: async (n: number) => target.slice(0, n),
              }),
            }),
          };
        },
      }),
      update: (table: unknown) => ({
        set: (patch: Row) => ({
          where: async () => {
            const target = table === storeRuns ? state.runs : state.requests;
            for (const row of target) Object.assign(row, patch);
            return target;
          },
        }),
      }),
    };
  },
}));

import {
  buildStoreRunFailureRow,
  buildStoreRunRow,
  dispatchStoreRun,
  isStoreDispatchConfigured,
  listStoreRuns,
  persistStoreRun,
  recentOkStoreRun,
  recentOkStoreRunAt,
  sanitizeItemStatusPatch,
  updateStoreRunItemStatus,
} from "../storeRunHistory";
import {
  approvedBatchEntries,
  distributeBatchLinks,
  filterStoreRuns,
  isReadyToAnnounce,
  parseStoreRunItemStatus,
  parseStoreRunRecord,
  parseStoreRunsBody,
  storeRunTag,
  type StoreRunRecord,
} from "../storeRunHistoryView";
import type { StoreRoundReport } from "../storeRun";

const REPORT: StoreRoundReport = {
  slot: "ranking",
  collected: 80,
  ranked: [
    {
      title: "Caixa Maquiagem Adolescente",
      price: 78.96,
      source: "mercado-livre",
      sold: 500,
      rating: 4.9,
      url: "https://www.mercadolivre.com.br/caixa/up/MLBU1",
      score: 85,
      reasons: ["muitas vendas recentes"],
    },
  ],
  scripts: [{ product: "Caixa Maquiagem Adolescente", script: "Roteiro completo." }],
  scriptFailures: [],
  captionFailures: [],
  dropped: [],
  tokensUsed: { "openai/gpt-oss-20b": 0, "openai/gpt-oss-120b": 5283 },
  callsMade: 6,
  fellBackTo8B: false,
  budgetExhausted: false,
  note: "Ranking final.",
};

function record(partial: Partial<StoreRunRecord>): StoreRunRecord {
  return {
    id: "run-1",
    slot: "ranking",
    ok: true,
    error: null,
    collected: 80,
    ranked: [],
    scripts: [],
    scriptFailures: [],
    dropped: [],
    tokensUsed: {},
    callsMade: 0,
    fellBack: false,
    budgetExhausted: false,
    note: null,
    diagnostics: [],
    browserSession: null,
    itemStatus: {},
    createdAt: "2026-12-11T17:00:00.000Z",
    ...partial,
  };
}

beforeEach(() => {
  state.runs = [];
  state.requests = [];
  state.failWith = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("buildStoreRunRow", () => {
  it("mapeia o relatório e resume os diagnósticos sem textSample", () => {
    const row = buildStoreRunRow(
      REPORT,
      [
        {
          niche: "beleza",
          url: "http://127.0.0.1:8000/products/search?site=MLB&query=Beleza%20barato",
          browserEnabled: true,
          navigated: true,
          pageTitle: "",
          textLength: 0,
          priceMatches: 20,
          looksLikeVerification: false,
          blockedByWall: false,
          source: "scraper",
          scraperTotalCount: 267,
          textSample: "amostra que não deve ir para o painel",
        },
      ],
      { restored: true, persisted: true }
    );
    expect(row.slot).toBe("ranking");
    expect(row.ok).toBe(true);
    expect(row.collected).toBe(80);
    expect(row.callsMade).toBe(6);
    expect(row.fellBack).toBe(false);
    expect(row.diagnostics).toEqual([
      { niche: "beleza", source: "scraper", priceMatches: 20, scraperTotalCount: 267 },
    ]);
    expect(row.browserSession).toEqual({ restored: true, persisted: true });
  });

  it("rodada que falhou vira linha ok=false com o erro", () => {
    const row = buildStoreRunFailureRow("triage", "STORE_PRECONDITIONS_NOT_CONFIRMED: x");
    expect(row.ok).toBe(false);
    expect(row.error).toContain("STORE_PRECONDITIONS_NOT_CONFIRMED");
    expect(row.ranked).toEqual([]);
    expect(row.scripts).toEqual([]);
  });
});

describe("persistStoreRun / listStoreRuns", () => {
  it("persiste e lista a rodada", async () => {
    const result = await persistStoreRun(buildStoreRunRow(REPORT));
    expect(result.persisted).toBe(true);
    const listing = await listStoreRuns(10);
    expect(listing.tableExists).toBe(true);
    expect(listing.runs).toHaveLength(1);
    expect(listing.runs[0].ranked[0].title).toBe("Caixa Maquiagem Adolescente");
    expect(listing.runs[0].scripts).toHaveLength(1);
  });

  it("falha ao persistir NÃO lança (best-effort)", async () => {
    state.failWith = Object.assign(new Error('relation "store_runs" does not exist'), {
      code: "42P01",
    });
    const result = await persistStoreRun(buildStoreRunRow(REPORT));
    expect(result).toEqual({ persisted: false, id: null });
  });

  it("tabela ausente na leitura é tableExists=false, não erro", async () => {
    state.failWith = Object.assign(new Error('relation "store_runs" does not exist'), {
      code: "42P01",
    });
    const listing = await listStoreRuns(10);
    expect(listing).toEqual({ tableExists: false, readError: false, runs: [] });
  });
});

describe("sanitizeItemStatusPatch", () => {
  it("aceita booleanos e link https; link vazio limpa", () => {
    expect(
      sanitizeItemStatusPatch({ chosen: true, affiliateLink: " https://mercadolivre.com.br/x " })
    ).toEqual({ chosen: true, affiliateLink: "https://mercadolivre.com.br/x" });
    expect(sanitizeItemStatusPatch({ affiliateLink: "" })).toEqual({ affiliateLink: "" });
  });

  it("recusa link não-https, tipos errados e patch vazio", () => {
    expect(sanitizeItemStatusPatch({ affiliateLink: "http://exemplo.com" })).toBeNull();
    expect(sanitizeItemStatusPatch({ affiliateLink: "não é url" })).toBeNull();
    expect(sanitizeItemStatusPatch({ chosen: "sim" })).toBeNull();
    expect(sanitizeItemStatusPatch({})).toBeNull();
    expect(sanitizeItemStatusPatch(null)).toBeNull();
  });
});

describe("updateStoreRunItemStatus", () => {
  it("mescla o status do produto e devolve o mapa", async () => {
    await persistStoreRun(buildStoreRunRow(REPORT));
    const key = "https://www.mercadolivre.com.br/caixa/up/MLBU1";
    const result = await updateStoreRunItemStatus(state.runs[0].id as string, key, {
      chosen: true,
      affiliateLink: "https://mercadolivre.com.br/afiliado",
      scriptUsed: true,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.itemStatus[key]).toEqual({
        chosen: true,
        affiliateLink: "https://mercadolivre.com.br/afiliado",
        videoPosted: false,
        scriptUsed: true,
        // F1: chosen sem executionState deriva aprovado (invariante).
        executionState: "approved",
        tag: "",
      });
    }
  });

  it("chave fora da rodada é ITEM_NOT_FOUND; rodada inexistente é RUN_NOT_FOUND", async () => {
    await persistStoreRun(buildStoreRunRow(REPORT));
    const missingItem = await updateStoreRunItemStatus(state.runs[0].id as string, "outro", {
      chosen: true,
    });
    expect(missingItem).toEqual({ ok: false, code: "ITEM_NOT_FOUND" });
    state.runs = [];
    const missingRun = await updateStoreRunItemStatus("id-x", "outro", { chosen: true });
    expect(missingRun).toEqual({ ok: false, code: "RUN_NOT_FOUND" });
  });
});

describe("disparo manual", () => {
  it("sem token, não está configurado e não dispara", async () => {
    vi.stubEnv("PLUTAO_STORE_DISPATCH_TOKEN", "");
    vi.stubEnv("ARTEMIS_GH_PAT", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    expect(isStoreDispatchConfigured()).toBe(false);
    const result = await dispatchStoreRun("ranking");
    expect(result).toEqual({ dispatched: false, error: "DISPATCH_TOKEN_NOT_CONFIGURED" });
  });

  it("com token, chama workflow_dispatch do browser-worker com o slot", async () => {
    vi.stubEnv("PLUTAO_STORE_DISPATCH_TOKEN", "token-de-teste");
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await dispatchStoreRun("ranking");
    expect(result).toEqual({ dispatched: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/actions/workflows/browser-worker.yml/dispatches");
    expect(JSON.parse(String(init.body))).toEqual({ ref: "main", inputs: { slot: "ranking" } });
  });

  it("GitHub recusando vira erro tipado (painel cai para a fila)", async () => {
    vi.stubEnv("PLUTAO_STORE_DISPATCH_TOKEN", "token-de-teste");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("forbidden", { status: 403 }))
    );
    const result = await dispatchStoreRun("triage");
    expect(result).toEqual({ dispatched: false, error: "GITHUB_DISPATCH_HTTP_403" });
  });
});

describe("filterStoreRuns / parseStoreRunsBody", () => {
  const runs = [
    record({
      id: "a",
      slot: "ranking",
      ok: true,
      createdAt: "2026-12-11T17:00:00.000Z",
      ranked: [
        { title: "Caixa Maquiagem", price: 78.96, score: 85, reasons: [] },
      ],
    }),
    record({
      id: "b",
      slot: "triage",
      ok: false,
      error: "STORE_PRECONDITIONS_NOT_CONFIRMED",
      createdAt: "2026-12-10T12:00:00.000Z",
    }),
  ];
  const now = new Date("2026-12-11T20:00:00.000Z");

  it("filtra por slot, status, busca e período", () => {
    const base = { slot: "all", status: "all", query: "", period: "all" } as const;
    expect(filterStoreRuns(runs, base, now)).toHaveLength(2);
    expect(filterStoreRuns(runs, { ...base, slot: "triage" }, now).map((r) => r.id)).toEqual(["b"]);
    expect(filterStoreRuns(runs, { ...base, status: "failed" }, now).map((r) => r.id)).toEqual(["b"]);
    expect(filterStoreRuns(runs, { ...base, query: "maquiagem" }, now).map((r) => r.id)).toEqual(["a"]);
    expect(filterStoreRuns(runs, { ...base, period: "today" }, now).map((r) => r.id)).toEqual(["a"]);
  });

  it("parse do payload valida a forma e descarta lixo", () => {
    const parsed = parseStoreRunsBody({
      ok: true,
      store: {
        tableExists: true,
        readError: false,
        dispatchConfigured: false,
        runs: [{ id: "a", slot: "ranking", ok: true, ranked: [{ title: "X", price: 10, score: 1 }] }, "lixo"],
        pendingRequests: [{ id: "r1", slot: "triage", status: "pending", createdAt: "2026-12-11T17:00:00.000Z" }],
      },
    });
    expect(parsed?.runs).toHaveLength(1);
    expect(parsed?.pendingRequests).toHaveLength(1);
    expect(parseStoreRunsBody({ ok: false })).toBeNull();
    expect(parseStoreRunsBody(null)).toBeNull();
  });
});

describe("deduplicação das tentativas agendadas (agendamento 2026-12-11)", () => {
  const NOW = new Date("2026-12-11T17:37:00.000Z"); // 14:37 -03, 2ª tentativa do ranking

  it("rodada OK recente do mesmo slot deduplica; a mais recente vence", () => {
    const at = recentOkStoreRunAt(
      [
        { slot: "ranking", ok: true, createdAt: new Date("2026-12-11T17:10:00.000Z") },
        { slot: "ranking", ok: true, createdAt: "2026-12-11T17:22:00.000Z" },
      ],
      "ranking",
      NOW
    );
    expect(at?.toISOString()).toBe("2026-12-11T17:22:00.000Z");
  });

  it("falha recente NÃO deduplica — a próxima tentativa roda de novo", () => {
    expect(
      recentOkStoreRunAt(
        [{ slot: "ranking", ok: false, createdAt: new Date("2026-12-11T17:22:00.000Z") }],
        "ranking",
        NOW
      )
    ).toBeNull();
  });

  it("rodada OK de outro slot ou fora da janela de 3h não deduplica", () => {
    expect(
      recentOkStoreRunAt(
        [
          { slot: "triage", ok: true, createdAt: new Date("2026-12-11T17:22:00.000Z") },
          // Ranking de ontem (5h+ atrás nunca bloqueia o slot seguinte).
          { slot: "ranking", ok: true, createdAt: new Date("2026-12-11T14:30:00.000Z") },
        ],
        "ranking",
        NOW
      )
    ).toBeNull();
  });

  it("recentOkStoreRun lê do banco e devolve a rodada recente", async () => {
    state.runs = [
      { slot: "ranking", ok: true, createdAt: new Date("2026-12-11T17:10:00.000Z") },
    ];
    const at = await recentOkStoreRun("ranking", NOW);
    expect(at?.toISOString()).toBe("2026-12-11T17:10:00.000Z");
  });

  it("recentOkStoreRun com banco fora do ar devolve null (rodada segue)", async () => {
    state.failWith = new Error("connection refused");
    await expect(recentOkStoreRun("ranking", NOW)).resolves.toBeNull();
  });
});

describe("F1 executor — fila de execução, etiqueta e link em lote", () => {
  const rankedItem = (title: string, url?: string) => ({
    title,
    price: 76,
    url,
    score: 85,
    reasons: [] as string[],
  });
  const status = (partial: Record<string, unknown>) => ({
    chosen: false,
    affiliateLink: "",
    videoPosted: false,
    scriptUsed: false,
    executionState: "pending" as const,
    tag: "",
    ...partial,
  });

  it("status antigo sem executionState: escolhido vira aprovado, resto pendente", () => {
    expect(parseStoreRunItemStatus({ chosen: true }).executionState).toBe("approved");
    expect(parseStoreRunItemStatus({ chosen: false }).executionState).toBe("pending");
    expect(
      parseStoreRunItemStatus({ chosen: true, executionState: "rejected" }).executionState
    ).toBe("rejected");
    expect(parseStoreRunItemStatus({ executionState: "voando" }).executionState).toBe(
      "pending"
    );
  });

  it("sanitize aceita executionState e etiqueta válidos, recusa inválidos", () => {
    expect(sanitizeItemStatusPatch({ executionState: "approved" })).toEqual({
      executionState: "approved",
    });
    expect(sanitizeItemStatusPatch({ executionState: "voando" })).toBeNull();
    expect(sanitizeItemStatusPatch({ tag: "plutao-20261212-ranking" })).toEqual({
      tag: "plutao-20261212-ranking",
    });
    expect(sanitizeItemStatusPatch({ tag: "com espaço" })).toBeNull();
    expect(sanitizeItemStatusPatch({ tag: "x".repeat(65) })).toBeNull();
  });

  it("etiqueta da rodada é determinística (data SP + slot)", () => {
    expect(storeRunTag({ slot: "ranking", createdAt: "2026-12-12T17:40:00.000Z" })).toBe(
      "plutao-20261212-ranking"
    );
    // 01:30 UTC ainda é dia 11 em São Paulo.
    expect(storeRunTag({ slot: "closing", createdAt: "2026-12-12T01:30:00.000Z" })).toBe(
      "plutao-20261211-closing"
    );
  });

  it("lote só inclui aprovados com URL, na ordem do ranking", () => {
    const run = record({
      ranked: [
        rankedItem("A", "https://ml.com/a"),
        rankedItem("B", "https://ml.com/b"),
        rankedItem("C"),
        rankedItem("D", "https://ml.com/d"),
      ],
      itemStatus: {
        "https://ml.com/a": status({ executionState: "approved" }),
        "https://ml.com/b": status({ executionState: "rejected" }),
        C: status({ executionState: "approved" }),
        "https://ml.com/d": status({ executionState: "approved" }),
      },
    });
    expect(approvedBatchEntries(run).map((e) => e.title)).toEqual(["A", "D"]);
  });

  it("distribui links colados por ordem e carimba a etiqueta", () => {
    const run = record({
      createdAt: "2026-12-12T17:40:00.000Z",
      ranked: [rankedItem("A", "https://ml.com/a"), rankedItem("D", "https://ml.com/d")],
      itemStatus: {
        "https://ml.com/a": status({ executionState: "approved" }),
        "https://ml.com/d": status({ executionState: "approved" }),
      },
    });
    const result = distributeBatchLinks(
      run,
      "https://mercadolivre.com.br/social/x/1\n\nhttps://mercadolivre.com.br/social/x/2\n"
    );
    expect(result).toEqual({
      ok: true,
      updates: [
        {
          key: "https://ml.com/a",
          affiliateLink: "https://mercadolivre.com.br/social/x/1",
          tag: "plutao-20261212-ranking",
        },
        {
          key: "https://ml.com/d",
          affiliateLink: "https://mercadolivre.com.br/social/x/2",
          tag: "plutao-20261212-ranking",
        },
      ],
    });
  });

  it("quantidade errada ou link inválido: erro claro e nada distribuído", () => {
    const run = record({
      ranked: [rankedItem("A", "https://ml.com/a"), rankedItem("D", "https://ml.com/d")],
      itemStatus: {
        "https://ml.com/a": status({ executionState: "approved" }),
        "https://ml.com/d": status({ executionState: "approved" }),
      },
    });
    const short = distributeBatchLinks(run, "https://mercadolivre.com.br/social/x/1");
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.error).toContain("Quantidade não bate");
    const http = distributeBatchLinks(
      run,
      "http://mercadolivre.com.br/social/x/1\nhttps://mercadolivre.com.br/social/x/2"
    );
    expect(http.ok).toBe(false);
    if (!http.ok) expect(http.error).toContain("não é https");
    const junk = distributeBatchLinks(run, "não é link\nhttps://mercadolivre.com.br/social/x/2");
    expect(junk.ok).toBe(false);
  });

  it("pronto para anunciar = aprovado + link; parse antigo segue renderizando", () => {
    expect(
      isReadyToAnnounce(status({ executionState: "approved", affiliateLink: "https://x" }))
    ).toBe(true);
    expect(isReadyToAnnounce(status({ executionState: "approved" }))).toBe(false);
    expect(
      isReadyToAnnounce(status({ executionState: "pending", affiliateLink: "https://x" }))
    ).toBe(false);
    // Rodada antiga (jsonb sem campos F1) continua parseável.
    const parsed = parseStoreRunRecord({
      id: "run-old",
      slot: "ranking",
      ok: true,
      ranked: [{ title: "Antigo", price: 10, score: 50, reasons: [] }],
      scripts: [{ product: "Antigo", script: "roteiro" }],
      itemStatus: { Antigo: { chosen: true, affiliateLink: "https://ml.com/x" } },
      createdAt: "2026-12-11T17:00:00.000Z",
    });
    expect(parsed?.ranked[0].imageUrl).toBeUndefined();
    expect(parsed?.scripts[0].caption).toBeUndefined();
    expect(parsed?.itemStatus["Antigo"].executionState).toBe("approved");
  });

  it("parse novo traz foto/vendedor/desconto/parcelas e legenda", () => {
    const parsed = parseStoreRunRecord({
      id: "run-new",
      slot: "ranking",
      ok: true,
      ranked: [
        {
          title: "Novo",
          price: 37.99,
          score: 85,
          reasons: [],
          imageUrl: "https://http2.mlstatic.com/foto.webp",
          sellerName: "KROMAX",
          sellerOfficialStore: true,
          previousPrice: 44,
          discountPercent: 13,
          installments: { count: 4, amount: 33.04, interestFree: true },
        },
      ],
      scripts: [{ product: "Novo", script: "roteiro", caption: "legenda #publi" }],
      createdAt: "2026-12-12T17:40:00.000Z",
    });
    expect(parsed?.ranked[0]).toMatchObject({
      imageUrl: "https://http2.mlstatic.com/foto.webp",
      sellerName: "KROMAX",
      discountPercent: 13,
      installments: { count: 4, amount: 33.04, interestFree: true },
    });
    expect(parsed?.scripts[0].caption).toBe("legenda #publi");
  });
});
