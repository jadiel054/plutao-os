import { describe, expect, it } from "vitest";
import {
  canTransitionStoreVideo,
  formatStoreVideoPrice,
  parseStoreVideosBody,
  storeVideoCandidates,
  storeVideoNarrationLines,
} from "../storeVideoView";
import {
  EMPTY_STORE_RUN_ITEM_STATUS,
  type StoreRunRecord,
} from "../storeRunHistoryView";

function makeRun(overrides: Partial<StoreRunRecord> = {}): StoreRunRecord {
  return {
    id: "run-1",
    slot: "ranking",
    ok: true,
    error: null,
    collected: 80,
    ranked: [
      {
        title: "Kit Maquiagem",
        price: 76,
        score: 85,
        reasons: [],
        url: "https://produto.mercadolivre.com.br/kit",
        imageUrl: "https://http2.mlstatic.com/foto.webp",
      },
      {
        title: "Sem Foto",
        price: 50,
        score: 80,
        reasons: [],
        url: "https://produto.mercadolivre.com.br/sem-foto",
      },
    ],
    scripts: [],
    scriptFailures: [],
    dropped: [],
    tokensUsed: {},
    callsMade: 6,
    fellBack: false,
    budgetExhausted: false,
    note: null,
    diagnostics: [],
    browserSession: null,
    itemStatus: {
      "https://produto.mercadolivre.com.br/kit": {
        ...EMPTY_STORE_RUN_ITEM_STATUS,
        chosen: true,
        executionState: "approved",
        affiliateLink: "https://mercadolivre.com.br/afiliado/kit",
      },
      "https://produto.mercadolivre.com.br/sem-foto": {
        ...EMPTY_STORE_RUN_ITEM_STATUS,
        chosen: true,
        executionState: "approved",
        affiliateLink: "https://mercadolivre.com.br/afiliado/sem-foto",
      },
    },
    createdAt: "2026-12-12T17:40:25.000Z",
    ...overrides,
  } as StoreRunRecord;
}

describe("storeVideoCandidates", () => {
  it("aprovado com link e foto é elegível", () => {
    const [kit] = storeVideoCandidates(makeRun());
    expect(kit.eligible).toBe(true);
    expect(kit.reason).toBeNull();
  });

  it("sem foto não é elegível e diz o motivo", () => {
    const [, semFoto] = storeVideoCandidates(makeRun());
    expect(semFoto.eligible).toBe(false);
    expect(semFoto.reason).toContain("foto");
  });

  it("sem aprovação/link não é elegível", () => {
    const run = makeRun({ itemStatus: {} });
    const [kit] = storeVideoCandidates(run);
    expect(kit.eligible).toBe(false);
    expect(kit.reason).toContain("Aprove");
  });
});

describe("canTransitionStoreVideo", () => {
  it("generated pode aprovar/descartar; pending não", () => {
    expect(canTransitionStoreVideo("generated", "approved")).toBe(true);
    expect(canTransitionStoreVideo("generated", "rejected")).toBe(true);
    expect(canTransitionStoreVideo("pending", "approved")).toBe(false);
    expect(canTransitionStoreVideo("rendering", "approved")).toBe(false);
  });

  it("failed/rejected podem voltar para pending; approved não", () => {
    expect(canTransitionStoreVideo("failed", "pending")).toBe(true);
    expect(canTransitionStoreVideo("rejected", "pending")).toBe(true);
    expect(canTransitionStoreVideo("approved", "pending")).toBe(false);
  });
});

describe("storeVideoNarrationLines", () => {
  it("remove direção de cena e quebra em frases", () => {
    const lines = storeVideoNarrationLines(
      "[Cena: caixa abrindo]\nChegou a encomenda! Olha esse kit completo.\nVisual: zoom no produto\nLink na bio."
    );
    expect(lines).toEqual([
      "Chegou a encomenda!",
      "Olha esse kit completo.",
      "Link na bio.",
    ]);
  });

  it("limita o total falado", () => {
    const script = Array.from({ length: 40 }, (_, i) => `Frase número ${i} do roteiro.`).join(" ");
    const lines = storeVideoNarrationLines(script);
    expect(lines.join(" ").length).toBeLessThanOrEqual(720);
    expect(lines.length).toBeGreaterThan(0);
  });
});

describe("formatStoreVideoPrice", () => {
  it("formata centavos em pt-BR", () => {
    expect(formatStoreVideoPrice(3799)).toBe("R$ 37,99");
    expect(formatStoreVideoPrice(123456)).toBe("R$ 1.234,56");
  });
});

describe("parseStoreVideosBody", () => {
  it("aceita payload válido e descarta registro inválido", () => {
    const parsed = parseStoreVideosBody({
      tableExists: true,
      videos: [
        {
          id: "v1",
          runId: "run-1",
          itemKey: "k",
          state: "generated",
          priceCents: 3799,
          videoUrl: "https://github.com/x/y/releases/download/store-videos/video-v1.mp4",
        },
        { id: "v2", state: "estado-invalido" },
      ],
    });
    expect(parsed?.tableExists).toBe(true);
    expect(parsed?.videos).toHaveLength(1);
    expect(parsed?.videos[0].state).toBe("generated");
  });

  it("rejeita payload sem tableExists/videos", () => {
    expect(parseStoreVideosBody({ videos: [] })).toBeNull();
    expect(parseStoreVideosBody(null)).toBeNull();
  });
});
