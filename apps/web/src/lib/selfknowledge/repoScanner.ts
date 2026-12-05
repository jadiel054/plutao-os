/**
 * Scanner de autoconhecimento do repositório — a Nix compreende a própria
 * casa. Lê a ÁRVORE do repositório via API GitHub (token do conector do
 * usuário) e persiste conhecimento ESTRUTURAL em `repo_knowledge`:
 *
 *   - INCREMENTAL por HEAD SHA: se o HEAD não mudou desde o último scan,
 *     NADA é refeito (sem trabalho redundante — exigência da frente).
 *   - RELAÇÕES: para arquivos-chave (entry points, rotas, dispatcher),
 *     o conteúdo é baixado e os imports resolvidos contra a árvore —
 *     não é indexação textual: são as dependências reais entre módulos.
 *   - RISCO: cada caminho é classificado por `classifyPathRisk` no momento
 *     da gravação (proteção proporcional nasce junto com o conhecimento).
 *
 * Todas as dependências externas são INJETADAS (fetcher de árvore, fetcher
 * de arquivo, store, relógio) — testes determinísticos sem rede.
 */

import { DEFAULT_REPO, type RepoKnowledgeStore, type RepoKnowledgeUpsert } from "./repoStore";
import { classifyPathRisk } from "./riskPolicy";

export type TreeEntry = {
  path: string;
  type: "blob" | "tree";
  size?: number;
  /** SHA do blob (quando a árvore o traz) — base da atualização incremental. */
  sha?: string;
};

export type RepoTreeFetcher = (repo: string) => Promise<{
  headSha: string;
  truncated: boolean;
  entries: TreeEntry[];
}>;

export type RepoFileFetcher = (repo: string, path: string) => Promise<string | null>;

export type RepoScannerDeps = {
  fetchTree: RepoTreeFetcher;
  fetchFile?: RepoFileFetcher;
  store: RepoKnowledgeStore;
  maxRelationFiles?: number;
  now?: () => Date;
};

export type ScanResult = {
  ok: true;
  repo: string;
  headSha: string;
  skipped: boolean;
  entriesStored: number;
  relationsMapped: number;
} | {
  ok: false;
  repo: string;
  error: string;
  code: "TRUNCATED_TREE" | "STORE_UNAVAILABLE" | "SCAN_FAILED";
};

/** Módulos de primeiro nível que definem a arquitetura do Plutão. */
const KNOWN_MODULES: readonly string[] = [
  "apps/web/src/app",
  "apps/web/src/lib/runtime",
  "apps/web/src/lib/capabilities",
  "apps/web/src/lib/connectors",
  "apps/web/src/lib/missions",
  "apps/web/src/lib/bots",
  "apps/web/src/lib/agentic",
  "apps/web/src/lib/agente",
  "apps/web/src/lib/selfknowledge",
  "apps/web/src/lib/evolution",
  "apps/web/src/lib/voice",
  "apps/web/src/components",
  "apps/android/native",
  "packages/db",
  "packages/domain",
  ".github/workflows",
  "docs",
];

export function inferModule(path: string): string | null {
  for (const m of KNOWN_MODULES) {
    if (path === m || path.startsWith(`${m}/`)) return m;
  }
  const top = path.split("/")[0];
  return top ? top : null;
}

/** Finalidade determinística por convenção de caminho do Plutão. */
export function inferPurpose(path: string): string | null {
  const p = path.toLowerCase();
  if (/(^|\/)route\.ts$/.test(p)) return "rota de API";
  if (/(^|\/)page\.tsx$/.test(p)) return "página de interface";
  if (/(^|\/)layout\.tsx$/.test(p)) return "layout de interface";
  if (/\.(test|pg\.integration|pg)\.tsx?$/.test(p)) return "teste automatizado";
  if (/migration|drizzle\//.test(p)) return "migration do banco";
  if (/\/schema\.ts$/.test(p)) return "definição de schema do banco";
  if (/(^|\/)manifests?\//.test(p)) return "manifesto de conector";
  if (/tools\/[a-z-]+\.ts$/.test(p)) return "tool do runtime agêntico";
  if (/(^|\/)workflows?\//.test(p)) return "workflow de CI/CD";
  if (/\.md$/.test(p)) return "documentação";
  if (/\.(png|jpg|jpeg|svg|ico|webp)$/.test(p)) return "asset visual";
  if (/\.(ts|tsx|js|jsx|mjs)$/.test(p)) return "módulo TypeScript";
  if (/\.(java|kt)$/.test(p)) return "código nativo Android";
  return null;
}

/**
 * Arquivos que recebem mapeamento de RELAÇÕES (imports). Limite proposital:
 * o objetivo é o grafo estrutural, não baixar o repositório inteiro.
 */
const RELATION_FILE_RULES: readonly RegExp[] = [
  /(^|\/)package\.json$/,
  /(^|\/)route\.ts$/,
  /(^|\/)dispatcher\.ts$/,
  /(^|\/)registry\.ts$/,
  /(^|\/)client\.ts$/,
  /(^|\/)sessionManager\.ts$/,
  /(^|\/)durableJobs\.ts$/,
  /(^|\/)layout\.tsx$/,
  /(^|\/)worker\.ts$/,
];

/** Extrai caminhos de import relativos ("./x", "../y", "@/lib/...") de um arquivo TS/JS. */
export function extractRelativeImports(source: string): string[] {
  const out = new Set<string>();
  const patterns = [
    /(?:^|[\s;])from\s+["']([^"']+)["']/g,
    /(?:^|[\s;])import\s*\(\s*["']([^"']+)["']\s*\)/g,
    /(?:^|[\s;])import\s+["']([^"']+)["']/g,
  ];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      const spec = m[1];
      if (spec.startsWith(".") || spec.startsWith("@/")) out.add(spec);
    }
  }
  return [...out];
}

/** Resolve um import relativo/alias contra a lista de caminhos conhecidos. */
export function resolveImportPath(fromPath: string, spec: string, knownPaths: ReadonlySet<string>): string | null {
  let target: string;
  if (spec.startsWith("@/")) {
    target = `apps/web/src/${spec.slice(2)}`;
  } else if (spec.startsWith(".")) {
    const base = fromPath.split("/").slice(0, -1);
    for (const seg of spec.split("/")) {
      if (seg === ".") continue;
      else if (seg === "..") base.pop();
      else base.push(seg);
    }
    target = base.join("/");
  } else {
    return null;
  }
  const candidates = [
    target,
    `${target}.ts`,
    `${target}.tsx`,
    `${target}/index.ts`,
    `${target}/index.tsx`,
    `${target}.java`,
  ];
  for (const c of candidates) {
    if (knownPaths.has(c)) return c;
  }
  return null;
}

/**
 * Executa o scan. Idempotente e incremental por HEAD SHA.
 * Falha CLOSED: árvore truncada ou store indisponível NUNCA persistem
 * conhecimento parcial mascarado como completo.
 */
export async function runRepoScan(opts: {
  userId: string;
  repo?: string;
  deps: RepoScannerDeps;
}): Promise<ScanResult> {
  const repo = opts.repo || DEFAULT_REPO;
  const { deps } = opts;
  try {
    const available = await deps.store.available();
    if (!available) {
      return { ok: false, repo, code: "STORE_UNAVAILABLE", error: "tabela repo_knowledge indisponível (migration 0044 não aplicada?) — scan recusado (fail-closed)" };
    }

    const tree = await deps.fetchTree(repo);
    if (tree.truncated) {
      return { ok: false, repo, code: "TRUNCATED_TREE", error: "árvore truncada pela API do GitHub — conhecimento parcial não é aceito" };
    }

    const currentHead = await deps.store.getHeadSha(opts.userId, repo);
    if (currentHead && currentHead === tree.headSha) {
      return { ok: true, repo, headSha: tree.headSha, skipped: true, entriesStored: 0, relationsMapped: 0 };
    }

    const knownPaths = new Set(tree.entries.filter((e) => e.type === "blob").map((e) => e.path));
    const relationFiles = tree.entries
      .filter((e) => e.type === "blob" && RELATION_FILE_RULES.some((re) => re.test(e.path)))
      .slice(0, opts.deps.maxRelationFiles ?? 60);

    const relationsByPath = new Map<string, string[]>();
    if (opts.deps.fetchFile) {
      for (const entry of relationFiles) {
        try {
          const source = await opts.deps.fetchFile(repo, entry.path);
          if (!source) continue;
          const resolved = extractRelativeImports(source)
            .map((spec) => resolveImportPath(entry.path, spec, knownPaths))
            .filter((v): v is string => Boolean(v));
          relationsByPath.set(entry.path, resolved);
        } catch {
          // falha ao baixar UM arquivo não derruba o scan estrutural
        }
      }
    }

    const now = (opts.deps.now ?? (() => new Date()))().toISOString();
    const entries: RepoKnowledgeUpsert[] = tree.entries.map((e) => ({
      repo,
      headSha: tree.headSha,
      path: e.path,
      kind: e.type === "tree" ? "dir" : "file",
      module: inferModule(e.path),
      purpose: inferPurpose(e.path),
      riskTier: classifyPathRisk(e.path).tier,
      relations: relationsByPath.get(e.path) ?? [],
      size: e.size ?? null,
      scannedAt: now,
    }));

    const stored = await deps.store.applyScan(opts.userId, repo, tree.headSha, entries);
    return {
      ok: true,
      repo,
      headSha: tree.headSha,
      skipped: false,
      entriesStored: stored,
      relationsMapped: relationsByPath.size,
    };
  } catch (err) {
    return {
      ok: false,
      repo,
      code: "SCAN_FAILED",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
