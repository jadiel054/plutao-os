/**
 * Binding de produção do scanner: conecta `repoScanner` às APIs reais do
 * GitHub usando o token do conector do usuário (mesmo padrão de
 * `lib/runtime/tools/github.ts`). Nenhuma lógica de política aqui — apenas
 * transporte. Falhas de rede/autenticação propagam para o caller, que
 * degrada com `SCAN_FAILED` (fail-closed: nada é persistido como completo).
 */

import { getAccessToken } from "@/lib/connectors/service";
import { createDrizzleRepoKnowledgeStore, type RepoKnowledgeStore } from "./repoStore";
import type { RepoFileFetcher, RepoScannerDeps, RepoTreeFetcher } from "./repoScanner";

type GhJson =
  | { ok: true; data: unknown }
  | { ok: false; error: string };

async function ghGet(userId: string, path: string, accept: string): Promise<GhJson> {
  const token = await getAccessToken(userId, "github");
  if (!token) return { ok: false, error: "GitHub não conectado ou token indisponível" };
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Plutao-OS",
    },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const msg =
      typeof body === "object" && body && "message" in body
        ? String((body as { message: unknown }).message)
        : `HTTP ${res.status}`;
    return { ok: false, error: msg };
  }
  if (!accept.includes("json")) {
    return { ok: true, data: await res.text() };
  }
  return { ok: true, data: await res.json() };
}

/**
 * Fábrica por usuário: a API GitHub é autenticada com o token do DONO do
 * conhecimento (isolamento por usuário — ninguém escaneia com token alheio).
 */
export function createGithubScannerDeps(userId: string, store?: RepoKnowledgeStore): RepoScannerDeps {
  const fetchTree: RepoTreeFetcher = async (repo) => {
    const [owner, name] = repo.split("/");
    if (!owner || !name) throw new Error(`repo inválido: ${repo}`);

    const repoRes = await ghGet(userId, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, "application/vnd.github+json");
    if (!repoRes.ok) throw new Error(repoRes.error);
    const branch = String((repoRes.data as { default_branch?: string }).default_branch || "main");

    const headRes = await ghGet(
      userId,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/${encodeURIComponent(branch)}`,
      "application/vnd.github+json"
    );
    if (!headRes.ok) throw new Error(headRes.error);
    const headSha = String((headRes.data as { sha?: string }).sha || "");
    if (!headSha) throw new Error("HEAD SHA indisponível");

    const treeRes = await ghGet(
      userId,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/trees/${encodeURIComponent(headSha)}?recursive=1`,
      "application/vnd.github+json"
    );
    if (!treeRes.ok) throw new Error(treeRes.error);
    const data = treeRes.data as { tree?: unknown[]; truncated?: boolean };
    const raw = Array.isArray(data.tree) ? data.tree : [];

    return {
      headSha,
      truncated: Boolean(data.truncated),
      entries: raw.map((it) => {
        const obj = it as Record<string, unknown>;
        return {
          path: String(obj.path ?? ""),
          type: obj.type === "tree" ? ("tree" as const) : ("blob" as const),
          size: typeof obj.size === "number" ? obj.size : undefined,
          sha: typeof obj.sha === "string" ? obj.sha : undefined,
        };
      }),
    };
  };

  const fetchFile: RepoFileFetcher = async (repo, path) => {
    const res = await ghGet(
      userId,
      `/repos/${repo}/contents/${encodeURI(path)}`,
      "application/vnd.github.raw"
    );
    if (!res.ok) return null;
    return typeof res.data === "string" ? res.data : null;
  };

  return {
    fetchTree,
    fetchFile,
    store: store ?? createDrizzleRepoKnowledgeStore(),
    maxRelationFiles: 60,
  };
}
