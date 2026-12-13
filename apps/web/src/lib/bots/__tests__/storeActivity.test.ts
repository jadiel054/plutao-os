import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Feed de atividade do Bot Loja (F2, migration 0049): teto do screenshot,
 * agrupamento por rodada, rodada ativa, janela de screenshots na leitura,
 * emissão best-effort com poda de retenção, degradação sem tabela e a
 * instrumentação `onEvent` do runner.
 */

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  inserted: [] as Row[],
  deleteCalls: 0,
  failInsert: null as Error | null,
  failSelect: null as Error | null,
  pruneKeys: [] as string[],
  recentKeys: [] as string[],
  eventRows: [] as Row[],
  shotRows: [] as Row[],
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    insert: () => ({
      values: async (row: Row) => {
        if (state.failInsert) throw state.failInsert;
        state.inserted.push(row);
      },
    }),
    delete: () => ({
      where: async () => {
        state.deleteCalls += 1;
      },
    }),
    select: (fields: Row) => ({
      from: () => {
        if (state.failSelect) throw state.failSelect;
        const keys = Object.keys(fields);
        if (keys.length === 1 && keys[0] === "runKey") {
          // Consulta agrupada por run_key (recentes na leitura, poda na escrita).
          const ordered = {
            orderBy: () => ({
              limit: async () => state.recentKeys.map((runKey) => ({ runKey })),
              offset: async () => state.pruneKeys.map((runKey) => ({ runKey })),
            }),
          };
          return {
            groupBy: () => ({
              ...ordered,
              having: () => ordered,
            }),
          };
        }
        if (keys.includes("hasScreenshot")) {
          return { where: () => ({ orderBy: async () => state.eventRows }) };
        }
        return { where: async () => state.shotRows };
      },
    }),
  }),
}));

import {
  activeRunKey,
  capScreenshot,
  emitStoreActivityEvent,
  groupEventsByRun,
  isRunActive,
  listStoreActivityEvents,
  recentScreenshotEventIds,
  MAX_STORE_SCREENSHOT_BASE64_CHARS,
  type StoreActivityEventRecord,
} from "../storeActivity";
import { runStoreRound, type StoreListing } from "../storeRun";
import { STORE_SLOTS } from "../storeSchedule";

function event(
  partial: Partial<StoreActivityEventRecord> & { id: string }
): StoreActivityEventRecord {
  return {
    runKey: "run-1",
    slot: "ranking",
    kind: "niche_collected",
    title: "evento",
    detail: {},
    createdAt: "2026-12-12T17:00:00.000Z",
    screenshotDataUrl: null,
    ...partial,
  };
}

beforeEach(() => {
  state.inserted = [];
  state.deleteCalls = 0;
  state.failInsert = null;
  state.failSelect = null;
  state.pruneKeys = [];
  state.recentKeys = [];
  state.eventRows = [];
  state.shotRows = [];
});

describe("capScreenshot", () => {
  it("mantém screenshot dentro do teto (inclusive exatamente no teto)", () => {
    const atCap = "a".repeat(MAX_STORE_SCREENSHOT_BASE64_CHARS);
    expect(capScreenshot(atCap, { niche: "casa-util" })).toEqual({
      screenshot: atCap,
      detail: { niche: "casa-util" },
    });
    expect(capScreenshot("abc")).toEqual({ screenshot: "abc", detail: {} });
  });

  it("acima do teto descarta a imagem e marca screenshotDropped sem mutar o detail", () => {
    const detail = { niche: "casa-util" };
    const over = "a".repeat(MAX_STORE_SCREENSHOT_BASE64_CHARS + 1);
    expect(capScreenshot(over, detail)).toEqual({
      screenshot: null,
      detail: { niche: "casa-util", screenshotDropped: true },
    });
    expect(detail).toEqual({ niche: "casa-util" });
  });

  it("sem screenshot, detail passa intacto", () => {
    expect(capScreenshot(null, { a: 1 })).toEqual({ screenshot: null, detail: { a: 1 } });
    expect(capScreenshot(undefined)).toEqual({ screenshot: null, detail: {} });
    expect(capScreenshot("")).toEqual({ screenshot: null, detail: {} });
  });
});

describe("groupEventsByRun / rodada ativa", () => {
  const now = new Date("2026-12-12T17:05:00.000Z");

  it("agrupa por run_key preservando ordem de aparição e dos eventos", () => {
    const groups = groupEventsByRun([
      event({ id: "1", runKey: "run-a", kind: "round_started" }),
      event({ id: "2", runKey: "run-b", slot: "closing", kind: "round_started" }),
      event({ id: "3", runKey: "run-a", kind: "ranking_ready" }),
    ]);
    expect(groups.map((g) => g.runKey)).toEqual(["run-a", "run-b"]);
    expect(groups[0].events.map((e) => e.id)).toEqual(["1", "3"]);
    expect(groups[1].slot).toBe("closing");
  });

  it("ativa: começou, não terminou e último evento há menos de 10 min", () => {
    const events = [
      event({ id: "1", kind: "round_started", createdAt: "2026-12-12T17:00:00.000Z" }),
      event({ id: "2", kind: "niche_collected", createdAt: "2026-12-12T17:04:00.000Z" }),
    ];
    expect(isRunActive(events, now)).toBe(true);
    expect(activeRunKey(events, now)).toBe("run-1");
  });

  it("não ativa depois de terminar/falhar/pular, nem sem round_started", () => {
    for (const kind of ["round_finished", "round_failed", "round_skipped"] as const) {
      const events = [
        event({ id: "1", kind: "round_started", createdAt: "2026-12-12T17:04:00.000Z" }),
        event({ id: "2", kind, createdAt: "2026-12-12T17:04:30.000Z" }),
      ];
      expect(isRunActive(events, now)).toBe(false);
    }
    expect(
      isRunActive(
        [event({ id: "1", kind: "niche_collected", createdAt: "2026-12-12T17:04:00.000Z" })],
        now
      )
    ).toBe(false);
  });

  it("rodada morta no meio deixa de parecer ativa aos 10 min (fronteira estrita)", () => {
    const events = [
      event({ id: "1", kind: "round_started", createdAt: "2026-12-12T16:55:00.000Z" }),
    ];
    expect(isRunActive(events, new Date("2026-12-12T17:04:59.000Z"))).toBe(true);
    expect(isRunActive(events, new Date("2026-12-12T17:05:00.000Z"))).toBe(false);
  });

  it("com várias rodadas, devolve a ativa mais recente", () => {
    const events = [
      event({ id: "1", runKey: "velha", kind: "round_started", createdAt: "2026-12-12T17:00:00.000Z" }),
      event({ id: "2", runKey: "nova", kind: "round_started", createdAt: "2026-12-12T17:03:00.000Z" }),
      event({ id: "3", runKey: "feita", kind: "round_started", createdAt: "2026-12-12T17:04:00.000Z" }),
      event({ id: "4", runKey: "feita", kind: "round_finished", createdAt: "2026-12-12T17:04:30.000Z" }),
    ];
    expect(activeRunKey(events, now)).toBe("nova");
    expect(activeRunKey([], now)).toBeNull();
  });
});

describe("recentScreenshotEventIds", () => {
  it("só os 6 screenshots mais recentes, ignorando eventos sem imagem", () => {
    const events = Array.from({ length: 8 }, (_, i) => ({
      id: `shot-${i}`,
      createdAt: `2026-12-12T17:0${i}:00.000Z`,
      hasScreenshot: true,
    }));
    events.push({ id: "sem-foto", createdAt: "2026-12-12T17:09:00.000Z", hasScreenshot: false });
    expect(recentScreenshotEventIds(events)).toEqual([
      "shot-7",
      "shot-6",
      "shot-5",
      "shot-4",
      "shot-3",
      "shot-2",
    ]);
  });
});

describe("emitStoreActivityEvent (best-effort)", () => {
  it("grava o evento com screenshot dentro do teto", async () => {
    await emitStoreActivityEvent({
      runKey: "run-1",
      slot: "ranking",
      kind: "screenshot",
      title: "Página de busca: Casa útil",
      detail: { niche: "casa-util" },
      screenshotBase64: "jpegbase64",
    });
    expect(state.inserted).toEqual([
      {
        runKey: "run-1",
        slot: "ranking",
        kind: "screenshot",
        title: "Página de busca: Casa útil",
        detail: { niche: "casa-util" },
        screenshot: "jpegbase64",
      },
    ]);
    // Sem rodada além da retenção: poda de skips antigos + poda de vídeos (F3).
    expect(state.deleteCalls).toBe(2);
  });

  it("screenshot acima do teto grava sem imagem e com screenshotDropped", async () => {
    await emitStoreActivityEvent({
      runKey: "run-1",
      slot: "ranking",
      kind: "screenshot",
      title: "Página de busca: Casa útil",
      screenshotBase64: "a".repeat(MAX_STORE_SCREENSHOT_BASE64_CHARS + 1),
    });
    expect(state.inserted[0].screenshot).toBeNull();
    expect(state.inserted[0].detail).toEqual({ screenshotDropped: true });
  });

  it("poda apaga rodadas além da retenção", async () => {
    state.pruneKeys = ["run-velha-1", "run-velha-2"];
    await emitStoreActivityEvent({
      runKey: "run-1",
      slot: "triage",
      kind: "round_started",
      title: "Rodada começou",
    });
    expect(state.inserted).toHaveLength(1);
    // Rodadas além da retenção + skips antigos + vídeos antigos (F3).
    expect(state.deleteCalls).toBe(3);
  });

  it("nunca lança: insert falhando, tabela ausente ou poda falhando", async () => {
    state.failInsert = new Error("banco fora do ar");
    await expect(
      emitStoreActivityEvent({ runKey: "r", slot: "triage", kind: "round_started", title: "x" })
    ).resolves.toBeUndefined();

    state.failInsert = Object.assign(
      new Error('relation "store_activity_events" does not exist'),
      { code: "42P01" }
    );
    await expect(
      emitStoreActivityEvent({ runKey: "r", slot: "triage", kind: "round_started", title: "x" })
    ).resolves.toBeUndefined();

    state.failInsert = null;
    state.failSelect = new Error("poda quebrou");
    await expect(
      emitStoreActivityEvent({ runKey: "r", slot: "triage", kind: "round_started", title: "x" })
    ).resolves.toBeUndefined();
    expect(state.inserted).toHaveLength(1);
  });
});

describe("listStoreActivityEvents", () => {
  it("tabela ausente (42P01) degrada para tableExists=false, sem lançar", async () => {
    state.failSelect = Object.assign(
      new Error('relation "store_activity_events" does not exist'),
      { code: "42P01" }
    );
    await expect(listStoreActivityEvents()).resolves.toEqual({
      tableExists: false,
      events: [],
    });
  });

  it("erro de banco que não é tabela ausente sobe para a rota (500 tipado)", async () => {
    state.failSelect = new Error("conexão caiu");
    await expect(listStoreActivityEvents()).rejects.toThrow("conexão caiu");
  });

  it("sem rodadas ainda: tableExists=true e feed vazio", async () => {
    state.recentKeys = [];
    await expect(listStoreActivityEvents()).resolves.toEqual({
      tableExists: true,
      events: [],
    });
  });

  it("monta eventos cronológicos e só os 6 screenshots recentes trazem imagem", async () => {
    state.recentKeys = ["run-1"];
    state.eventRows = [
      {
        id: "inicio",
        runKey: "run-1",
        slot: "ranking",
        kind: "round_started",
        title: "Rodada começou",
        detail: null,
        createdAt: new Date("2026-12-12T17:00:00.000Z"),
        hasScreenshot: false,
      },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `shot-${i}`,
        runKey: "run-1",
        slot: "ranking",
        kind: "screenshot",
        title: `Página ${i}`,
        detail: { niche: "casa-util" },
        createdAt: new Date(`2026-12-12T17:0${i + 1}:00.000Z`),
        hasScreenshot: true,
      })),
    ];
    state.shotRows = Array.from({ length: 8 }, (_, i) => ({
      id: `shot-${i}`,
      screenshot: `jpeg-${i}`,
    }));

    const listing = await listStoreActivityEvents(5);
    expect(listing.tableExists).toBe(true);
    expect(listing.events.map((e) => e.id)).toEqual([
      "inicio",
      "shot-0",
      "shot-1",
      "shot-2",
      "shot-3",
      "shot-4",
      "shot-5",
      "shot-6",
      "shot-7",
    ]);
    expect(listing.events[0].detail).toEqual({});
    expect(listing.events[0].createdAt).toBe("2026-12-12T17:00:00.000Z");
    const withImage = listing.events.filter((e) => e.screenshotDataUrl !== null);
    expect(withImage.map((e) => e.id)).toEqual([
      "shot-2",
      "shot-3",
      "shot-4",
      "shot-5",
      "shot-6",
      "shot-7",
    ]);
    expect(withImage[0].screenshotDataUrl).toBe("data:image/jpeg;base64,jpeg-2");
  });
});

describe("runStoreRound — instrumentação onEvent (F2)", () => {
  const listings: StoreListing[] = [
    { title: "Liquidificador bom", price: 129, sold: 150, rating: 4.9, commissionRate: 0.12, source: "mercado-livre" },
    { title: "Air fryer", price: 199, sold: 200, rating: 4.9, commissionRate: 0.1, source: "mercado-livre" },
    { title: "Fone baratinho", price: 59, sold: 30, rating: 4.6, commissionRate: 0.05, source: "shopee" },
  ];

  it("emite niche_collected, ranking_ready e script_generated na ordem", async () => {
    const events: Array<{ kind: string; title: string; detail?: Record<string, unknown> }> = [];
    const complete = vi.fn(async ({ prompt }: { prompt: string }) => ({
      content: prompt.startsWith("Reavalie")
        ? "ranking ok"
        : "Roteiro falado.\n---LEGENDA---\nLegenda pronta #publi",
      tokensUsed: 100,
    }));
    const report = await runStoreRound({
      slot: STORE_SLOTS[1], // ranking
      complete,
      collect: async (niche) => (niche.id === "casa-util" ? listings : []),
      niches: [
        { id: "casa-util", label: "Casa útil" },
        { id: "beleza", label: "Beleza" },
      ],
      confirmPreconditions: true,
      onEvent: (event) => {
        events.push(event);
      },
    });
    expect(report.scripts).toHaveLength(3);
    expect(events.map((e) => e.kind)).toEqual([
      "niche_collected",
      "niche_collected",
      "ranking_ready",
      "script_generated",
      "script_generated",
      "script_generated",
    ]);
    expect(events[0].detail).toEqual({ niche: "casa-util", nicheLabel: "Casa útil", collected: 3 });
    expect(events[1].detail).toEqual({ niche: "beleza", nicheLabel: "Beleza", collected: 0 });
    const ranking = events[2].detail as { collected: number; top: Array<{ title: string; score: number }> };
    expect(ranking.collected).toBe(3);
    expect(ranking.top[0].title).toBe(report.ranked[0].title);
    expect(ranking.top[0].score).toBe(report.ranked[0].score);
    expect(events[3].detail).toMatchObject({ hasCaption: true });
  });

  it("roteiro que falha não emite script_generated (conta em scriptFailures)", async () => {
    const kinds: string[] = [];
    const complete = vi.fn(async ({ prompt }: { prompt: string }) => {
      if (prompt.includes("Crie 1 roteiro") && prompt.includes("Air fryer")) {
        throw new Error("modelo caiu");
      }
      return {
        content: prompt.startsWith("Reavalie") ? "ranking ok" : "Roteiro sem legenda.",
        tokensUsed: 100,
      };
    });
    const report = await runStoreRound({
      slot: STORE_SLOTS[1],
      complete,
      collect: async () => listings,
      niches: [{ id: "casa-util", label: "Casa útil" }],
      confirmPreconditions: true,
      onEvent: (event) => {
        kinds.push(event.kind);
      },
    });
    expect(report.scriptFailures).toEqual(["Air fryer"]);
    expect(kinds.filter((k) => k === "script_generated")).toHaveLength(2);
    expect(report.captionFailures).toHaveLength(2);
  });

  it("onEvent que lança não derruba a rodada", async () => {
    const report = await runStoreRound({
      slot: STORE_SLOTS[0], // triage, sem modelo
      complete: vi.fn(),
      collect: async () => listings,
      niches: [{ id: "casa-util", label: "Casa útil" }],
      confirmPreconditions: true,
      onEvent: () => {
        throw new Error("feed quebrou");
      },
    });
    expect(report.collected).toBe(3);
    expect(report.ranked.length).toBeGreaterThan(0);
  });
});
