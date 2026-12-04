import { describe, expect, it } from "vitest";
import { extractPageContent, readPage, readPageWithDepth } from "../pageReader";

function html(title: string, body: string, links: string[] = []): string {
  return `<html><head><title>${title}</title></head><body>${body}${links
    .map((l) => `<a href="${l}">link</a>`)
    .join("")}</body></html>`;
}

describe("pageReader — leitura REAL de páginas (conteúdo = dado NÃO confiável)", () => {
  it("extrai título, texto visível (sem script/style) e links do mesmo host", () => {
    const page = html(
      "MCP Docs",
      "<script>evil()</script><style>.x{}</style><p>Model Context Protocol explicado.</p>",
      ["https://mcp.example.com/tools", "https://other.example.com/x", "#anchor"]
    );
    const { title, text, links } = extractPageContent(page, "https://mcp.example.com/intro");
    expect(title).toBe("MCP Docs");
    expect(text).toContain("Model Context Protocol explicado.");
    expect(text).not.toContain("evil()");
    expect(links).toEqual(["https://mcp.example.com/tools"]);
  });

  it("lê página com fetch injetado; fetch null é FALHA, nunca sucesso vazio", async () => {
    const ok = await readPage({ url: "https://mcp.example.com/intro", fetch: async () => html("T", "conteúdo real") });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.title).toBe("T");
      expect(ok.bytes).toBeGreaterThan(0);
      expect(ok.text).toContain("conteúdo real");
    }

    const fail = await readPage({ url: "https://mcp.example.com/intro", fetch: async () => null });
    expect(fail.ok).toBe(false);
  });

  it("guard SSRF recusa localhost, IPs privados e hosts internos", async () => {
    for (const url of [
      "http://127.0.0.1:3000/admin",
      "http://localhost/x",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/internal",
      "https://service.internal/health",
      "https://user:pass@example.com/",
    ]) {
      const r = await readPage({ url, fetch: async () => html("T", "x") });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("guard");
    }
  });

  it("readPageWithDepth aprofunda links do mesmo host com orçamento e sem revisitar", async () => {
    const pages: Record<string, string> = {
      "https://docs.example.com/intro": html("Intro", "começo", [
        "https://docs.example.com/tools",
        "https://docs.example.com/intro",
      ]),
      "https://docs.example.com/tools": html("Tools", "ferramentas", ["https://docs.example.com/servers"]),
      "https://docs.example.com/servers": html("Servers", "servidores"),
    };
    const session = await readPageWithDepth({
      url: "https://docs.example.com/intro",
      maxPages: 3,
      fetch: async (url) => pages[url] ?? null,
    });
    expect(session.pages.map((p) => p.url)).toEqual([
      "https://docs.example.com/intro",
      "https://docs.example.com/tools",
      "https://docs.example.com/servers",
    ]);
    expect(session.failures).toHaveLength(0);
  });

  it("link que falha na leitura não quebra a sessão (falha registrada)", async () => {
    const session = await readPageWithDepth({
      url: "https://docs.example.com/intro",
      maxPages: 3,
      fetch: async (url) => (url.endsWith("broken") ? null : html("Intro", "x", ["https://docs.example.com/broken"])),
    });
    expect(session.pages).toHaveLength(1);
    expect(session.failures).toHaveLength(1);
  });
});
