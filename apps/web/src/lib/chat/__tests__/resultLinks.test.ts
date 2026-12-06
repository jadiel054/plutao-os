import { describe, expect, it } from "vitest";
import { extractResultLinks } from "../resultLinks";

describe("extractResultLinks", () => {
  it("retorna [] quando nao ha URL", () => {
    expect(extractResultLinks("Pull request criada com sucesso.")).toEqual([]);
    expect(extractResultLinks("")).toEqual([]);
  });

  it("rotula PR do GitHub como Abrir pull request", () => {
    const links = extractResultLinks(
      'PR criada: {"html_url":"https://github.com/jadiel054/plutao-os/pull/227"}',
    );
    expect(links).toEqual([
      { url: "https://github.com/jadiel054/plutao-os/pull/227", label: "Abrir pull request" },
    ]);
  });

  it("rotula dominio vercel.app como Abrir deploy", () => {
    const links = extractResultLinks("Deploy pronto em https://plutao-os.vercel.app.");
    expect(links).toEqual([
      { url: "https://plutao-os.vercel.app", label: "Abrir deploy" },
    ]);
  });

  it("remove pontuacao final grudada e deduplica", () => {
    const links = extractResultLinks(
      "Veja https://exemplo.com/docs, e de novo https://exemplo.com/docs.",
    );
    expect(links).toEqual([{ url: "https://exemplo.com/docs", label: "Abrir link" }]);
  });

  it("limita a 3 links mantendo a ordem de aparicao", () => {
    const text = [
      "https://a.com/1",
      "https://b.com/2",
      "https://c.com/3",
      "https://d.com/4",
    ].join(" ");
    expect(extractResultLinks(text)).toHaveLength(3);
    expect(extractResultLinks(text)[0]?.url).toBe("https://a.com/1");
  });
});
