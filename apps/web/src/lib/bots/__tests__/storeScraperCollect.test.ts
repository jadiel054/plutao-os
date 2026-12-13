import { describe, expect, it } from "vitest";
import {
  buildMlScraperSearchUrl,
  fetchMlScraperListings,
  getMlScraperBaseUrl,
  mapMlScraperResult,
  ML_SCRAPER_MAX_LISTINGS_PER_NICHE,
  ML_SCRAPER_PINNED_COMMIT,
  parseMlScraperSearchResponse,
} from "../storeScraperCollect";

/** Amostra modelada no formato real da run #13 (`spike-search.json`). */
const SCRAPER_RESPONSE = {
  site: "MLB",
  query: "Casa Útil barato",
  count: 638,
  per_page: 50,
  results: [
    {
      id: "MLB4794045293",
      title:
        "Gel Mata Baratas Inseticida Isca Repelente Para Barata Alemã Francesinha Imidacloprid 10g",
      link: "https://www.mercadolivre.com.br/gel-mata-baratas/p/MLB56339017",
      price: { current: { amount: 19, currency: "BRL" }, previous: null },
      rating: 4.6,
      sold_quantity: 100,
    },
    {
      id: "MLB4794045294",
      title: "Kit 3 Gel Mata Barata Kromax Seringa 10g",
      link: "https://www.mercadolivre.com.br/kit-3-gel-mata-barata/p/MLB56339018",
      price: { current: { amount: 37.99, currency: "BRL" }, previous: { amount: 44, currency: "BRL" } },
      rating: 4.8,
      sold_quantity: 1000,
    },
    // Sem preço válido: descartado, não quebra o resto.
    { id: "MLB000", title: "Produto sem preço", price: { current: null } },
    // Sem título: descartado.
    { id: "MLB001", price: { current: { amount: 10, currency: "BRL" } } },
  ],
};

function stubFetch(body: unknown, status = 200) {
  return async (_url: string) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

describe("Coleta do Bot Loja via scraper (sidecar)", () => {
  it("fixa o commit do scraper provado no spike", () => {
    expect(ML_SCRAPER_PINNED_COMMIT).toBe("13580c8ae767b46340fa318cffd3afc7142cc9ea");
  });

  it("lê a URL base do ambiente e ignora valor em branco", () => {
    expect(getMlScraperBaseUrl({ PLUTAO_ML_SCRAPER_URL: "http://127.0.0.1:8000/" })).toBe(
      "http://127.0.0.1:8000"
    );
    expect(getMlScraperBaseUrl({})).toBeUndefined();
    expect(getMlScraperBaseUrl({ PLUTAO_ML_SCRAPER_URL: "   " })).toBeUndefined();
  });

  it("monta a URL de busca do sidecar (site MLB, query codificada)", () => {
    expect(buildMlScraperSearchUrl("http://127.0.0.1:8000", "Casa Útil barato")).toBe(
      "http://127.0.0.1:8000/products/search?site=MLB&query=Casa%20%C3%9Atil%20barato"
    );
    expect(buildMlScraperSearchUrl("http://127.0.0.1:8000/", "Beleza barato")).toBe(
      "http://127.0.0.1:8000/products/search?site=MLB&query=Beleza%20barato"
    );
  });

  it("mapeia um resultado do scraper para StoreListing", () => {
    const listing = mapMlScraperResult(SCRAPER_RESPONSE.results[0]);
    expect(listing).toEqual({
      title:
        "Gel Mata Baratas Inseticida Isca Repelente Para Barata Alemã Francesinha Imidacloprid 10g",
      price: 19,
      source: "mercado-livre",
      sold: 100,
      rating: 4.6,
      url: "https://www.mercadolivre.com.br/gel-mata-baratas/p/MLB56339017",
      externalId: "MLB4794045293",
    });
  });

  it("descarta resultado sem título ou sem preço válido", () => {
    expect(mapMlScraperResult(SCRAPER_RESPONSE.results[2])).toBeUndefined();
    expect(mapMlScraperResult(SCRAPER_RESPONSE.results[3])).toBeUndefined();
    expect(mapMlScraperResult(null)).toBeUndefined();
    expect(mapMlScraperResult("texto")).toBeUndefined();
    expect(
      mapMlScraperResult({ title: "X", price: { current: { amount: 0, currency: "BRL" } } })
    ).toBeUndefined();
  });

  it("parseia a resposta da busca, descarta inválidos e devolve o total", () => {
    const { listings, totalCount } = parseMlScraperSearchResponse(SCRAPER_RESPONSE);
    expect(totalCount).toBe(638);
    expect(listings).toHaveLength(2);
    expect(listings[0]?.title).toContain("Gel Mata Baratas");
    expect(listings[1]?.price).toBe(37.99);
    expect(listings[1]?.sold).toBe(1000);
  });

  it("resposta sem results vira lista vazia com total 0", () => {
    expect(parseMlScraperSearchResponse(null)).toEqual({ listings: [], totalCount: 0 });
    expect(parseMlScraperSearchResponse({})).toEqual({ listings: [], totalCount: 0 });
    expect(parseMlScraperSearchResponse({ count: 5, results: "nada" })).toEqual({
      listings: [],
      totalCount: 5,
    });
  });

  it("limita a 20 listings por nicho", () => {
    const many = {
      count: 100,
      results: Array.from({ length: 30 }, (_, i) => ({
        title: `Produto ${i}`,
        price: { current: { amount: 10 + i, currency: "BRL" } },
      })),
    };
    const { listings } = parseMlScraperSearchResponse(many);
    expect(listings).toHaveLength(ML_SCRAPER_MAX_LISTINGS_PER_NICHE);
  });

  it("busca no sidecar e devolve listings + total + status", async () => {
    const seen: string[] = [];
    const fetchFn = async (url: string) => {
      seen.push(url);
      return stubFetch(SCRAPER_RESPONSE, 200)(url);
    };
    const outcome = await fetchMlScraperListings("http://127.0.0.1:8000", "Casa Útil barato", {
      fetchFn,
    });
    expect(seen[0]).toBe(
      "http://127.0.0.1:8000/products/search?site=MLB&query=Casa%20%C3%9Atil%20barato"
    );
    expect(outcome.httpStatus).toBe(200);
    expect(outcome.totalCount).toBe(638);
    expect(outcome.listings).toHaveLength(2);
  });

  it("HTTP != 200 lança MlScraperError com o status", async () => {
    await expect(
      fetchMlScraperListings("http://127.0.0.1:8000", "Casa Útil barato", {
        fetchFn: stubFetch({ error: "forbidden" }, 403),
      })
    ).rejects.toMatchObject({ name: "MlScraperError", httpStatus: 403 });
  });

  it("JSON inválido lança MlScraperError", async () => {
    const badJson = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("Unexpected token");
      },
    });
    await expect(
      fetchMlScraperListings("http://127.0.0.1:8000", "Casa Útil barato", { fetchFn: badJson })
    ).rejects.toMatchObject({ name: "MlScraperError" });
  });

  it("sidecar fora do ar lança MlScraperError (quem chama faz o fallback)", async () => {
    const down = async () => {
      throw new Error("fetch failed");
    };
    await expect(
      fetchMlScraperListings("http://127.0.0.1:8000", "Casa Útil barato", { fetchFn: down })
    ).rejects.toMatchObject({ name: "MlScraperError" });
  });
});

describe("F1 executor — matéria-prima do scraper (formato real da run #13)", () => {
  it("mapeia id, product_id, foto, vendedor oficial, desconto e parcelas", () => {
    const listing = mapMlScraperResult({
      id: "MLB4794045293",
      product_id: "MLB56339017",
      title: "Gel Mata Baratas 10g",
      link: "https://www.mercadolivre.com.br/gel/p/MLB56339017",
      image: "https://http2.mlstatic.com/D_NQ_NP_638699-MLA112319347970_062026-O.webp",
      seller: { name: "KROMAX por ETOOLS", is_official_store: true },
      price: {
        current: { amount: 37.99, currency: "BRL" },
        previous: { amount: 44, currency: "BRL" },
        discount_percent: 13,
        installments: {
          quantity: 4,
          amount: { amount: 33.04, currency: "BRL" },
          is_interest_free: true,
        },
      },
      rating: 4.6,
      sold_quantity: 100,
    });
    expect(listing).toMatchObject({
      externalId: "MLB4794045293",
      productId: "MLB56339017",
      imageUrl:
        "https://http2.mlstatic.com/D_NQ_NP_638699-MLA112319347970_062026-O.webp",
      sellerName: "KROMAX por ETOOLS",
      sellerOfficialStore: true,
      previousPrice: 44,
      discountPercent: 13,
      installments: { count: 4, amount: 33.04, interestFree: true },
    });
  });

  it("seller null e campos ausentes não quebram nem inventam valor", () => {
    const listing = mapMlScraperResult({
      title: "Produto simples",
      price: { current: { amount: 50, currency: "BRL" }, previous: null, installments: null },
      seller: null,
      image: null,
    });
    expect(listing).toBeDefined();
    expect(listing?.sellerName).toBeUndefined();
    expect(listing?.imageUrl).toBeUndefined();
    expect(listing?.previousPrice).toBeUndefined();
    expect(listing?.installments).toBeUndefined();
  });

  it("foto não-https e desconto inválido são descartados", () => {
    const listing = mapMlScraperResult({
      title: "Produto",
      image: "http://exemplo.com/foto.jpg",
      price: {
        current: { amount: 50, currency: "BRL" },
        previous: { amount: 40, currency: "BRL" },
        discount_percent: 150,
      },
    });
    expect(listing?.imageUrl).toBeUndefined();
    expect(listing?.previousPrice).toBeUndefined(); // anterior menor que o atual
    expect(listing?.discountPercent).toBeUndefined();
  });
});
