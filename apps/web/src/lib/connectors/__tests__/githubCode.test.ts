import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { githubCodeSearch, githubTree, parseGithubBlobUrl, githubGetFileRaw } from "../githubCode";

describe("githubCode", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe("githubCodeSearch", () => {
    it("SEM owner/repo busca em CÓDIGO PÚBLICO global (sem qualificador repo:)", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ items: [] }),
      } as Response);
      global.fetch = fetchMock as unknown as typeof fetch;

      const res = await githubCodeSearch("test-token", { query: "model context protocol server" });
      expect(res.ok).toBe(true);
      const calledUrl = String(fetchMock.mock.calls[0][1]?.url ?? fetchMock.mock.calls[0][0]);
      expect(calledUrl).toContain("/search/code?");
      const q = decodeURIComponent(calledUrl.split("q=")[1]?.split("&")[0] ?? "");
      expect(q).not.toContain("repo:");
      expect(q).toContain("model context protocol server");
      if (res.ok) expect(res.output).toContain("busca global");
    });

    it("searches code within repo and returns paths and snippets", async () => {
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            items: [
              {
                path: "src/index.ts",
                html_url: "https://github.com/user/my-repo/blob/main/src/index.ts",
                text_matches: [{ fragment: "const app = express();\napp.listen(3000);" }],
              },
            ],
          }),
      } as Response);

      const res = await githubCodeSearch("test-token", {
        owner: "user",
        repo: "my-repo",
        query: "express",
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.items).toHaveLength(1);
        expect(res.items[0].path).toBe("src/index.ts");
        expect(res.items[0].matches[0].fragment).toContain("const app = express()");
        expect(res.output).toContain("Busca de código em user/my-repo para \"express\"");
      }
    });
  });

  describe("githubTree", () => {
    it("fetches repository tree", async () => {
      global.fetch = vi
        .fn()
        // get default branch if tree_sha not provided
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ default_branch: "main" }),
        } as Response)
        // get tree
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              tree: [
                { path: "src", type: "tree", sha: "sha-tree-1" },
                { path: "src/index.ts", type: "blob", size: 1024, sha: "sha-blob-1" },
              ],
              truncated: false,
            }),
        } as Response);

      const res = await githubTree("test-token", {
        owner: "user",
        repo: "my-repo",
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.tree).toHaveLength(2);
        expect(res.tree[0].path).toBe("src");
        expect(res.tree[1].size).toBe(1024);
        expect(res.output).toContain("Árvore de arquivos de user/my-repo@main");
      }
    });
  });

  describe("parseGithubBlobUrl", () => {
    it("extrai owner/repo, ref e path de um html_url de blob", () => {
      expect(parseGithubBlobUrl("https://github.com/outro/projeto/blob/main/src/mcp/server.ts")).toEqual({
        repository: "outro/projeto",
        ref: "main",
        path: "src/mcp/server.ts",
      });
    });

    it("retorna null para URL que não é blob do GitHub", () => {
      expect(parseGithubBlobUrl("https://github.com/outro/projeto")).toBeNull();
      expect(parseGithubBlobUrl("https://example.com/a/b/blob/main/x.ts")).toBeNull();
    });
  });

  describe("githubGetFileRaw — F1: leitura REAL de arquivo via Contents API raw", () => {
    it("lê conteúdo com Accept raw, ref e limita bytes", async () => {
      const calls: { url: string; headers: Record<string, string> }[] = [];
      global.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
        return new Response("x".repeat(200), { status: 200, headers: { etag: '"abc123"' } });
      }) as unknown as typeof fetch;
      const res = await githubGetFileRaw("token", { repository: "outro/projeto", path: "src/mcp/server.ts", ref: "main", maxBytes: 100 });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.truncated).toBe(true);
      expect(res.bytes).toBe(100);
      expect(res.sha).toContain("abc123");
      expect(calls).toHaveLength(1);
      expect(calls[0].headers.Accept).toBe("application/vnd.github.raw");
      expect(calls[0].headers.Authorization).toBe("Bearer token");
      expect(calls[0].url).toContain("/repos/outro/projeto/contents/src/mcp/server.ts");
      expect(calls[0].url).toContain("ref=main");
    });

    it("falha HTTP vira erro honesto (nunca conteúdo)", async () => {
      global.fetch = (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch;
      const res = await githubGetFileRaw("token", { repository: "outro/projeto", path: "nope.ts" });
      expect(res.ok).toBe(false);
    });

    it("repository inválido é recusado sem rede", async () => {
      const fetchMock = vi.fn();
      global.fetch = fetchMock as unknown as typeof fetch;
      const res = await githubGetFileRaw("token", { repository: "sem-barra", path: "x.ts" });
      expect(res.ok).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
