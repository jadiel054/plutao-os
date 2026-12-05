import { describe, expect, it } from "vitest";
import { contentHashOf } from "../researchStore";
import { runDeepResearch } from "../research";
import { createMemoryResearchSessionStore } from "../researchStore";
import type { WebSearchResult } from "../webSearch";

type FakePage = { url: string; title: string; text: string; links?: string[] };

function makeFakeWeb(pagesByUrl: Record<string, FakePage>, searchResults?: WebSearchResult[]) {
  const fetchedUrls: string[] = [];
  const webSearch = async (_query: string) => {
    const results =
      searchResults ??
      Object.values(pagesByUrl).map((p) => ({ title: p.title, url: p.url, snippet: p.text.slice(0, 50) }));
    return { ok: true as const, results, engine: "fake" };
  };
  const readPages = async (url: string, maxPages: number) => {
    const pages: Extract<ReturnType<typeof Object>, never>[] = [];
    void maxPages;
    const out: { ok: true; url: string; title: string; text: string; links: string[]; bytes: number; fetchedAt: string }[] = [];
    const failures: { ok: false; url: string; error: string }[] = [];
    const first = pagesByUrl[url];
    if (!first) {
      return { pages: out, failures: [{ ok: false as const, url, error: "não encontrada" }] };
    }
    fetchedUrls.push(url);
    out.push({ ok: true as const, url: first.url, title: first.title, text: first.text, links: first.links ?? [], bytes: first.text.length, fetchedAt: "2026-01-01T00:00:00Z" });
    void pages;
    return { pages: out, failures };
  };
  return { webSearch, readPages, fetchedUrls };
}

describe("pesquisa PROFUNDA — busca + leitura real + memória + detecção de mudanças", () => {
  const PAGES: Record<string, FakePage> = {
    "https://docs.example.com/mcp": {
      url: "https://docs.example.com/mcp",
      title: "MCP Docs",
      text: "Model Context Protocol: servidores expõem tools, resources e prompts via JSON-RPC.",
      links: [],
    },
    "https://docs.example.com/agents": {
      url: "https://docs.example.com/agents",
      title: "Agent Architectures",
      text: "Multi-agent orchestration: coordinator delegates to specialized workers with verification.",
      links: [],
    },
  };

  it("abre e LÊ páginas: fonte só é evidência quando foi efetivamente lida", async () => {
    const sessions = createMemoryResearchSessionStore();
    const fake = makeFakeWeb(PAGES);
    const outcome = await runDeepResearch({
      userId: "u1",
      topic: "mcp",
      question: "como servidores MCP expõem ferramentas",
      deps: { sessions, webSearch: fake.webSearch, readPages: fake.readPages },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.sourcesRead).toHaveLength(2);
    expect(fake.fetchedUrls).toEqual(["https://docs.example.com/mcp", "https://docs.example.com/agents"]);
    expect(outcome.findings.some((f) => f.evidence.includes("https://docs.example.com/mcp"))).toBe(true);
    expect(outcome.conclusions).toContain("Fontes efetivamente lidas: 2");

    const saved = await sessions.findLatestByQuestion("u1", (await import("../researchStore")).questionHashOf("mcp como servidores MCP expõem ferramentas"));
    expect(saved?.sources.every((s) => s.fetched && s.bytes > 0 && s.contentHash === contentHashOf(PAGES[s.url].text))).toBe(true);
  });

  it("página indisponível vira snippetOnly — NUNCA evidência de conteúdo", async () => {
    const broken: Record<string, FakePage> = {
      "https://docs.example.com/mcp": PAGES["https://docs.example.com/mcp"],
    };
    const fake = makeFakeWeb(broken, [
      { title: "MCP Docs", url: "https://docs.example.com/mcp", snippet: "s" },
      { title: "Inacessível", url: "https://docs.example.com/down", snippet: "s" },
    ]);
    const outcome = await runDeepResearch({
      userId: "u1",
      topic: "mcp",
      question: "pergunta",
      deps: { webSearch: fake.webSearch, readPages: fake.readPages },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.sourcesRead).toHaveLength(1);
    expect(outcome.snippetsOnly).toContain("https://docs.example.com/down");
    expect(outcome.findings.every((f) => !f.evidence.includes("https://docs.example.com/down"))).toBe(true);
  });

  it("segunda pesquisa da MESMA pergunta reutiliza a sessão anterior e detecta MUDANÇAS", async () => {
    const sessions = createMemoryResearchSessionStore();
    const fake1 = makeFakeWeb({
      "https://docs.example.com/mcp": { url: "https://docs.example.com/mcp", title: "MCP v1", text: "versão antiga do protocolo", links: [] },
    });
    const first = await runDeepResearch({
      userId: "u1",
      topic: "mcp",
      question: "o que há de novo no MCP",
      deps: { sessions, webSearch: fake1.webSearch, readPages: fake1.readPages },
    });
    expect(first.ok && first.previousSessionId).toBeNull();

    const fake2 = makeFakeWeb({
      "https://docs.example.com/mcp": { url: "https://docs.example.com/mcp", title: "MCP v2", text: "versão NOVA do protocolo com streaming", links: [] },
    });
    const second = await runDeepResearch({
      userId: "u1",
      topic: "mcp",
      question: "o que há de novo no MCP",
      deps: { sessions, webSearch: fake2.webSearch, readPages: fake2.readPages },
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.previousSessionId).toBe(first.ok ? first.sessionId : null);
    expect(second.changedSinceLast).toBe(true);
    expect(second.changeDetails.some((c) => c.includes("conteúdo alterado"))).toBe(true);
  });

  it("segunda pesquisa SEM mudanças reporta nenhuma mudança (não repete investigação como nova)", async () => {
    const sessions = createMemoryResearchSessionStore();
    const fake = makeFakeWeb({
      "https://docs.example.com/mcp": { url: "https://docs.example.com/mcp", title: "MCP", text: "texto estável", links: [] },
    });
    await runDeepResearch({ userId: "u1", topic: "mcp", question: "pergunta estável", deps: { sessions, webSearch: fake.webSearch, readPages: fake.readPages } });
    const second = await runDeepResearch({ userId: "u1", topic: "mcp", question: "pergunta estável", deps: { sessions, webSearch: fake.webSearch, readPages: fake.readPages } });
    expect(second.ok && second.changedSinceLast).toBe(false);
  });

  it("busca E leitura falhando → falha honesta (nada inventado)", async () => {
    const outcome = await runDeepResearch({
      userId: "u1",
      topic: "x",
      question: "pergunta",
      deps: {
        webSearch: async () => ({ ok: false as const, error: "engine down" }),
        readPages: async () => ({ pages: [], failures: [] }),
      },
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error).toContain("nenhuma fonte acessível");
  });

  it("fontes de CÓDIGO interno entram como snippet, nunca como leitura de página", async () => {
    const fake = makeFakeWeb({
      "https://docs.example.com/mcp": PAGES["https://docs.example.com/mcp"],
    });
    const outcome = await runDeepResearch({
      userId: "u1",
      topic: "mcp",
      question: "pergunta",
      deps: {
        webSearch: fake.webSearch,
        readPages: fake.readPages,
        searchCode: async () => [{ kind: "github_code", title: "src/tools/mcp.ts", url: "https://github.com/x", snippet: "case" }],
      },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snippetsOnly.some((s) => s.includes("github.com"))).toBe(true);
    expect(outcome.sourcesRead.every((s) => !s.url.includes("github.com"))).toBe(true);
  });

  it("F1: code search GLOBAL seguido de LEITURA REAL do arquivo — conteúdo vira evidência com hash", async () => {
    const fake = makeFakeWeb({});
    const readCalls: { repo: string; path: string; ref?: string }[] = [];
    const outcome = await runDeepResearch({
      userId: "u1",
      topic: "mcp",
      question: "como outros projetos implementam servidores MCP",
      deps: {
        webSearch: async () => ({ ok: true as const, results: [], engine: "fake" }),
        readPages: fake.readPages,
        searchCode: async () => [
          {
            kind: "github_code",
            title: "src/mcp/server.ts",
            url: "https://github.com/outro/projeto/blob/main/src/mcp/server.ts",
            snippet: "class McpServer",
            repo: "outro/projeto",
            path: "src/mcp/server.ts",
            ref: "main",
          },
        ],
        readRepoFile: async (repo, path, ref) => {
          readCalls.push({ repo, path, ref });
          return `export class McpServer { /* implementação real lida de ${repo} */ }`;
        },
      },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(readCalls).toEqual([{ repo: "outro/projeto", path: "src/mcp/server.ts", ref: "main" }]);
    expect(outcome.sourcesRead).toHaveLength(1);
    expect(outcome.sourcesRead[0].url).toBe("https://github.com/outro/projeto/blob/main/src/mcp/server.ts");
    expect(outcome.sourcesRead[0].bytes).toBeGreaterThan(0);
    expect(outcome.status).toBe("complete");
    expect(outcome.snippetsOnly).toHaveLength(0);

    const saved = await (await import("../researchStore")).createMemoryResearchSessionStore();
    void saved;
  });

  it("F1: SÓ snippets (leitura do arquivo falha) ⇒ pesquisa INCOMPLETA, nunca sucesso de pesquisa profunda", async () => {
    const fake = makeFakeWeb({});
    const outcome = await runDeepResearch({
      userId: "u1",
      topic: "mcp",
      question: "pergunta sobre código",
      deps: {
        webSearch: async () => ({ ok: true as const, results: [], engine: "fake" }),
        readPages: fake.readPages,
        searchCode: async () => [
          {
            kind: "github_code",
            title: "src/x.ts",
            url: "https://github.com/outro/projeto/blob/main/src/x.ts",
            snippet: "trecho",
            repo: "outro/projeto",
            path: "src/x.ts",
            ref: "main",
          },
        ],
        readRepoFile: async () => null,
      },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.status).toBe("incomplete");
    expect(outcome.sourcesRead).toHaveLength(0);
    expect(outcome.snippetsOnly).toHaveLength(1);
    expect(outcome.conclusions).toContain("PESQUISA INCOMPLETA");
    expect(outcome.uncertainties.some((u) => u.includes("apenas em snippets"))).toBe(true);
  });
});
