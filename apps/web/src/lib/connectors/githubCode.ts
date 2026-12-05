/**
 * GitHub Code Search and Tree API (github.code.search, github.tree).
 * Code search queries within repo and extracts code snippets.
 * Repository tree fetches full or non-recursive tree items with sizes and types.
 */

import { getAccessToken } from "@/lib/connectors/service";

export type GithubCodeSearchOptions = {
  /** Opcionais: quando ausentes, a busca é GLOBAL no código público do GitHub. */
  owner?: string;
  repo?: string;
  query: string;
  per_page?: number;
};

export type GithubTreeOptions = {
  owner: string;
  repo: string;
  tree_sha?: string;
  recursive?: boolean;
};

export type GithubCodeSearchResult =
  | {
      ok: true;
      output: string;
      items: Array<{
        path: string;
        htmlUrl: string;
        matches: Array<{ fragment: string }>;
        /** Repositório dono do resultado (owner/repo) — habilita leitura REAL do arquivo. */
        repository: string | null;
        /** Ref (branch/tag) do resultado, quando identificável. */
        ref: string | null;
      }>;
    }
  | { ok: false; error: string };

/** Extrai `owner/repo`, ref e path de um html_url de blob do GitHub. */
export function parseGithubBlobUrl(htmlUrl: string): { repository: string; ref: string; path: string } | null {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/.exec(htmlUrl);
  if (!m) return null;
  const [, owner, repo, ref, path] = m;
  return { repository: `${owner}/${repo}`, ref, path: decodeURIComponent(path) };
}

export type GithubTreeResult =
  | {
      ok: true;
      output: string;
      tree: Array<{
        path: string;
        type: "blob" | "tree";
        size?: number;
        sha: string;
      }>;
      truncated?: boolean;
    }
  | { ok: false; error: string };

async function ghJson(
  token: string,
  method: string,
  path: string,
  headers?: Record<string, string>
): Promise<{ ok: true; status: number; data: unknown } | { ok: false; status: number; error: string }> {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Plutao-OS",
      ...headers,
    },
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* keep raw text */
  }
  if (!res.ok) {
    const msg =
      typeof data === "object" && data && "message" in data
        ? String((data as { message: unknown }).message)
        : `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: msg };
  }
  return { ok: true, status: res.status, data };
}

export async function githubCodeSearch(
  token: string,
  opts: GithubCodeSearchOptions
): Promise<GithubCodeSearchResult> {
  const owner = opts.owner?.trim() ?? "";
  const repo = opts.repo?.trim() ?? "";
  const query = opts.query.trim();
  const perPage = Math.min(30, Math.max(1, opts.per_page ?? 10));

  if (!query) {
    return { ok: false, error: "query é obrigatória" };
  }

  const q = owner && repo ? `${query} repo:${owner}/${repo}` : query;
  const res = await ghJson(
    token,
    "GET",
    `/search/code?q=${encodeURIComponent(q)}&per_page=${perPage}`,
    {
      Accept: "application/vnd.github.v3.text-match+json",
    }
  );

  if (!res.ok) {
    return { ok: false, error: `Falha na busca de código: ${res.error}` };
  }

  const data = res.data as { items?: unknown[] };
  const rawItems = Array.isArray(data.items) ? data.items : [];

  const items = rawItems.map((it) => {
    const obj = it as Record<string, unknown>;
    const path = String(obj.path ?? "");
    const htmlUrl = String(obj.html_url ?? "");
    const textMatches = Array.isArray(obj.text_matches) ? obj.text_matches : [];
    const matches = textMatches.map((m) => ({
      fragment: String((m as { fragment?: string }).fragment ?? ""),
    }));
    const repositoryObj = (obj.repository ?? null) as Record<string, unknown> | null;
    const repository = repositoryObj && typeof repositoryObj.full_name === "string" ? repositoryObj.full_name : parseGithubBlobUrl(htmlUrl)?.repository ?? null;
    const ref = parseGithubBlobUrl(htmlUrl)?.ref ?? null;
    return { path, htmlUrl, matches, repository, ref };
  });

  const formattedBlocks = items.map((item, idx) => {
    const matchSnippets = item.matches
      .map((m) => m.fragment.trim())
      .filter(Boolean)
      .slice(0, 3)
      .join("\n---\n");
    return [
      `${idx + 1}. ${item.path}`,
      `   URL: ${item.htmlUrl}`,
      matchSnippets ? `   Trechos:\n${matchSnippets.split("\n").map((l) => `   | ${l}`).join("\n")}` : "   (sem prévia de trecho)",
    ].join("\n");
  });

  const scope = owner && repo ? `${owner}/${repo}` : "código público (busca global)";
  const output = [
    `Busca de código em ${scope} para "${query}" (${items.length} resultados):`,
    formattedBlocks.join("\n\n") || "(nenhum resultado encontrado)",
  ].join("\n");

  return {
    ok: true,
    items,
    output,
  };
}

export async function githubTree(
  token: string,
  opts: GithubTreeOptions
): Promise<GithubTreeResult> {
  const owner = opts.owner.trim();
  const repo = opts.repo.trim();

  if (!owner || !repo) {
    return { ok: false, error: "owner e repo são obrigatórios" };
  }

  let treeSha = opts.tree_sha?.trim();

  // If no treeSha provided, find default branch
  if (!treeSha) {
    const repoRes = await ghJson(
      token,
      "GET",
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    );
    if (repoRes.ok) {
      treeSha = String((repoRes.data as { default_branch?: string }).default_branch || "main");
    } else {
      treeSha = "main";
    }
  }

  const recursiveFlag = opts.recursive !== false ? "1" : "0";
  const treeRes = await ghJson(
    token,
    "GET",
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(treeSha)}?recursive=${recursiveFlag}`
  );

  if (!treeRes.ok) {
    return { ok: false, error: `Falha ao obter árvore do repositório: ${treeRes.error}` };
  }

  const data = treeRes.data as { tree?: unknown[]; truncated?: boolean };
  const rawTree = Array.isArray(data.tree) ? data.tree : [];
  const truncated = Boolean(data.truncated);

  const tree = rawTree.map((it) => {
    const obj = it as Record<string, unknown>;
    const type = obj.type === "tree" ? ("tree" as const) : ("blob" as const);
    return {
      path: String(obj.path ?? ""),
      type,
      size: typeof obj.size === "number" ? obj.size : undefined,
      sha: String(obj.sha ?? ""),
    };
  });

  const lines = tree.slice(0, 100).map((item) => {
    const icon = item.type === "tree" ? "📁" : "📄";
    const sizeStr = item.size !== undefined ? ` (${item.size} bytes)` : "";
    return `${icon} ${item.path}${sizeStr}`;
  });

  const output = [
    `Árvore de arquivos de ${owner}/${repo}@${treeSha} (${tree.length} itens${truncated ? ", truncada pela API" : ""}):`,
    lines.join("\n") || "(árvore vazia)",
    tree.length > 100 ? `... e mais ${tree.length - 100} itens.` : "",
  ].filter(Boolean).join("\n");

  return {
    ok: true,
    tree,
    truncated,
    output,
  };
}

export async function githubCodeSearchWithUserId(
  userId: string,
  opts: GithubCodeSearchOptions
): Promise<GithubCodeSearchResult> {
  const token = await getAccessToken(userId, "github");
  if (!token) return { ok: false, error: "GitHub não conectado ou token indisponível" };
  return githubCodeSearch(token, opts);
}

export type GithubRawFileOptions = {
  repository: string;
  path: string;
  ref?: string;
  maxBytes?: number;
};

export type GithubRawFileResult =
  | { ok: true; content: string; truncated: boolean; bytes: number; sha: string | null }
  | { ok: false; error: string };

const RAW_FILE_DEFAULT_MAX_BYTES = 120_000;

/**
 * Leitura REAL do conteúdo de um arquivo de repositório PÚBLICO via Contents
 * API (Accept: application/vnd.github.raw), com autenticação e teto de bytes.
 * Retorna sha do blob para rastreabilidade da evidência.
 */
export async function githubGetFileRaw(
  token: string,
  opts: GithubRawFileOptions
): Promise<GithubRawFileResult> {
  const repository = opts.repository.trim();
  const path = opts.path.replace(/^\/+/, "").trim();
  if (!repository || !path || repository.split("/").length !== 2) {
    return { ok: false, error: "repository (owner/repo) e path são obrigatórios" };
  }
  const maxBytes = Math.min(1_000_000, Math.max(1, opts.maxBytes ?? RAW_FILE_DEFAULT_MAX_BYTES));
  const refQuery = opts.ref ? `?ref=${encodeURIComponent(opts.ref)}` : "";
  const [owner, repoName] = repository.split("/");
  try {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents/${path
        .split("/")
        .map((p) => encodeURIComponent(p))
        .join("/")}${refQuery}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.raw",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "Plutao-OS",
        },
      }
    );
    if (!res.ok) {
      return { ok: false, error: `Falha ao ler arquivo ${repository}/${path}: HTTP ${res.status}` };
    }
    const text = await res.text();
    const truncated = text.length > maxBytes;
    const content = truncated ? text.slice(0, maxBytes) : text;
    const shaHeader = res.headers.get("etag")?.replace(/"/g, "") ?? null;
    return { ok: true, content, truncated, bytes: content.length, sha: shaHeader };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function githubGetFileRawWithUserId(
  userId: string,
  opts: GithubRawFileOptions
): Promise<GithubRawFileResult> {
  const token = await getAccessToken(userId, "github");
  if (!token) return { ok: false, error: "GitHub não conectado ou token indisponível" };
  return githubGetFileRaw(token, opts);
}

export async function githubTreeWithUserId(
  userId: string,
  opts: GithubTreeOptions
): Promise<GithubTreeResult> {
  const token = await getAccessToken(userId, "github");
  if (!token) return { ok: false, error: "GitHub não conectado ou token indisponível" };
  return githubTree(token, opts);
}
