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
