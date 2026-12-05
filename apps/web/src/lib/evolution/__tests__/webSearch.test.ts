import { describe, expect, it } from "vitest";
import { decodeDdgHref, parseDuckDuckGoHtml, runWebSearch, stripTags } from "../webSearch";

const DDG_HTML = `
<div class="result">
  <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fmodelcontextprotocol.io%2Fintroduction&amp;rut=abc">MCP Introduction</a>
  <a class="result__snippet" href="#">Model Context Protocol docs about servers and tools.</a>
</div>
<div class="result">
  <a class="result__a" href="https://example.com/docs">Direct Docs</a>
  <a class="result__snippet" href="#">A direct link.</a>
</div>
`;

describe("webSearch — busca REAL com dados não confiáveis", () => {
  it("parseia resultados DDG (redirect uddg decodificado + snippet)", () => {
    const results = parseDuckDuckGoHtml(DDG_HTML);
    expect(results).toHaveLength(2);
    expect(results[0].url).toBe("https://modelcontextprotocol.io/introduction");
    expect(results[0].title).toBe("MCP Introduction");
    expect(results[0].snippet).toContain("Model Context Protocol");
    expect(results[1].url).toBe("https://example.com/docs");
  });

  it("decodeDdgHref recusa URLs inseguras (SSRF) — link interno não vira resultado", () => {
    expect(decodeDdgHref("//duckduckgo.com/l/?uddg=http%3A%2F%2F127.0.0.1%3A8080%2Fadmin")).toBeNull();
    expect(decodeDdgHref("//duckduckgo.com/l/?uddg=http%3A%2F%2F169.254.169.254%2Fmetadata")).toBeNull();
    expect(decodeDdgHref("//duckduckgo.com/l/?uddg=http%3A%2F%2Flocalhost%2Fx")).toBeNull();
    expect(decodeDdgHref("//duckduckgo.com/l/?uddg=https%3A%2F%2Fok.example.com")).toBe("https://ok.example.com/");
  });

  it("runWebSearch com fetch injetado funciona; falha de rede é honesta", async () => {
    const ok = await runWebSearch({ query: "model context protocol", fetch: async () => DDG_HTML });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.results.length).toBe(2);

    const empty = await runWebSearch({ query: "nada", fetch: async () => "<html></html>" });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error).toContain("nenhum resultado");

    const down = await runWebSearch({ query: "nada", fetch: async () => null });
    expect(down.ok).toBe(false);
    if (!down.ok) expect(down.error).toContain("indisponível");
  });

  it("consulta vazia é recusada", async () => {
    const r = await runWebSearch({ query: "   ", fetch: async () => DDG_HTML });
    expect(r.ok).toBe(false);
  });

  it("stripTags remove HTML e decodifica entidades", () => {
    expect(stripTags("<b>a</b> &amp; <i>b</i> &#39;c&#39;")).toBe("a & b 'c'");
  });
});
