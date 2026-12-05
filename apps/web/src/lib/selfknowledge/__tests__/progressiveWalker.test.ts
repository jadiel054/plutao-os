import { describe, expect, it } from "vitest";
import {
  analyzablePaths,
  createDefaultWalkerDeps,
  orderForWalk,
  walkRepoAnalysis,
} from "../progressiveWalker";
import { createMemoryRepoAnalysisStore, createMemoryRepoScanStateStore } from "../analysisStore";

const HEAD_A = "head-aaa";
const HEAD_B = "head-bbb";

function tree(entries: { path: string; sha: string; type?: "blob" | "tree" }[]) {
  return entries.map((e) => ({ path: e.path, type: e.type ?? ("blob" as const), sha: e.sha, size: 100 }));
}

function makeDeps(
  files: Record<string, string>,
  shas: Record<string, string>,
  opts: { maxFiles?: number; maxBytes?: number; extraKnownPaths?: string[] } = {}
) {
  const fetchCalls: string[] = [];
  return {
    deps: createDefaultWalkerDeps({
      analysis: createMemoryRepoAnalysisStore(),
      scanState: createMemoryRepoScanStateStore(),
      fetchFile: async (_repo: string, path: string) => {
        fetchCalls.push(path);
        return files[path] ?? null;
      },
      knownPaths: new Set([...Object.keys(files), ...(opts.extraKnownPaths ?? [])]),
      maxFiles: opts.maxFiles,
      maxBytes: opts.maxBytes,
    }),
    fetchCalls,
  };
}

describe("progressiveWalker — cobertura UNIVERSAL com checkpoints", () => {
  const FILES: Record<string, string> = {
    "src/a.ts": "export const a = 1;",
    "src/deep/b.ts": "export const b = 2;",
    "src/deep/c.ts": "export const c = 3;",
    "assets/logo.png": "binary-not-analyzable",
    "package-lock.json": "{}",
  };
  const SHAS: Record<string, string> = {
    "src/a.ts": "sha-a1",
    "src/deep/b.ts": "sha-b1",
    "src/deep/c.ts": "sha-c1",
    "assets/logo.png": "sha-png",
    "package-lock.json": "sha-lock",
  };

  it("ordem determinística por profundidade e caminho", () => {
    expect(orderForWalk(["src/z.ts", "src/a/b/c.ts", "src/a.ts"])).toEqual(["src/a.ts", "src/z.ts", "src/a/b/c.ts"]);
  });

  it("orçamento divide o trabalho em execuções (multi-run) até cobertura COMPLETA", async () => {
    const { deps } = makeDeps(FILES, SHAS, { maxFiles: 2 });
    const entries = tree([
      { path: "src/a.ts", sha: SHAS["src/a.ts"] },
      { path: "src/deep/b.ts", sha: SHAS["src/deep/b.ts"] },
      { path: "src/deep/c.ts", sha: SHAS["src/deep/c.ts"] },
    ]);

    const r1 = await walkRepoAnalysis({ userId: "u1", repo: "jadiel054/plutao-os", headSha: HEAD_A, treeEntries: entries, deps });
    expect(r1.ok && r1.analyzed).toBe(2);
    expect(r1.ok && r1.complete).toBe(false);
    expect(r1.ok && r1.coverage.pending).toBe(1);

    const r2 = await walkRepoAnalysis({ userId: "u1", repo: "jadiel054/plutao-os", headSha: HEAD_A, treeEntries: entries, deps });
    expect(r2.ok && r2.analyzed).toBe(1);
    expect(r2.ok && r2.complete).toBe(true);
    expect(r2.ok && r2.coverage).toEqual({ total: 3, analyzed: 3, partial: 0, unsupported: 0, skipped: 0, pending: 0, failed: 0 });
  });

  it("execução interrompida RETOMA do checkpoint (cursor), sem repetir", async () => {
    const { deps, fetchCalls } = makeDeps(FILES, SHAS, { maxFiles: 1 });
    const entries = tree([
      { path: "src/a.ts", sha: SHAS["src/a.ts"] },
      { path: "src/deep/b.ts", sha: SHAS["src/deep/b.ts"] },
      { path: "src/deep/c.ts", sha: SHAS["src/deep/c.ts"] },
    ]);
    await walkRepoAnalysis({ userId: "u1", repo: "jadiel054/plutao-os", headSha: HEAD_A, treeEntries: entries, deps });
    expect(fetchCalls).toEqual(["src/a.ts"]);
    const r2 = await walkRepoAnalysis({ userId: "u1", repo: "jadiel054/plutao-os", headSha: HEAD_A, treeEntries: entries, deps });
    expect(r2.ok && r2.processed).toBe(1);
    expect(fetchCalls).toEqual(["src/a.ts", "src/deep/b.ts"]);
  });

  it("mudança de HEAD com blob NÃO alterado NÃO re-analiza (incremental por arquivo)", async () => {
    const { deps, fetchCalls } = makeDeps(FILES, SHAS, { maxFiles: 10 });
    const entriesA = tree([{ path: "src/a.ts", sha: "sha-a1" }, { path: "src/deep/b.ts", sha: "sha-b1" }]);
    await walkRepoAnalysis({ userId: "u1", repo: "jadiel054/plutao-os", headSha: HEAD_A, treeEntries: entriesA, deps });
    fetchCalls.length = 0;

    const entriesB = tree([{ path: "src/a.ts", sha: "sha-a1" }, { path: "src/deep/b.ts", sha: "sha-b2" }]);
    const r = await walkRepoAnalysis({ userId: "u1", repo: "jadiel054/plutao-os", headSha: HEAD_B, treeEntries: entriesB, deps });
    expect(r.ok && r.analyzed).toBe(1);
    expect(fetchCalls).toEqual(["src/deep/b.ts"]);
  });

  it("conteúdo indisponível é marcado FAILED (honesto), nunca 'analisado'", async () => {
    const { deps } = makeDeps(
      { "src/a.ts": "export const a = 1;" },
      { "src/a.ts": "sha-a1", "src/missing.ts": "sha-m1" },
      { maxFiles: 10, extraKnownPaths: ["src/missing.ts"] }
    );
    const entries = tree([{ path: "src/a.ts", sha: "sha-a1" }, { path: "src/missing.ts", sha: "sha-m1" }]);
    const r = await walkRepoAnalysis({ userId: "u1", repo: "jadiel054/plutao-os", headSha: HEAD_A, treeEntries: entries, deps });
    expect(r.ok && r.analyzed).toBe(1);
    expect(r.ok && r.failed).toBe(1);
    expect(r.ok && r.coverage).toEqual({ total: 2, analyzed: 1, partial: 0, unsupported: 0, skipped: 0, pending: 0, failed: 1 });
    expect(r.ok && r.complete).toBe(true);
  });

  it("binários e lockfiles ficam FORA da fila (universal só para o analisável)", async () => {
    const { deps, fetchCalls } = makeDeps(FILES, SHAS, { maxFiles: 10 });
    const entries = tree([
      { path: "src/a.ts", sha: "sha-a1" },
      { path: "assets/logo.png", sha: "sha-png" },
      { path: "package-lock.json", sha: "sha-lock" },
    ]);
    expect(analyzablePaths(entries)).toEqual(["src/a.ts"]);
    await walkRepoAnalysis({ userId: "u1", repo: "jadiel054/plutao-os", headSha: HEAD_A, treeEntries: entries, deps });
    expect(fetchCalls).toEqual(["src/a.ts"]);
  });

  it("formato NÃO suportado é UNSUPPORTED — nunca classificado como análise completa", async () => {
    const files = {
      "docs/readme.md": "# Título\nTexto markdown não é código.",
      "src/a.ts": "export const a = 1;",
    };
    const shas = { "docs/readme.md": "sha-md", "src/a.ts": "sha-a1" };
    const { deps } = makeDeps(files, shas, { maxFiles: 10 });
    const r = await walkRepoAnalysis({
      userId: "u1",
      repo: "jadiel054/plutao-os",
      headSha: HEAD_A,
      treeEntries: tree([{ path: "docs/readme.md", sha: "sha-md" }, { path: "src/a.ts", sha: "sha-a1" }]),
      deps,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.unsupported).toBe(1);
    expect(r.analyzed).toBe(1);
    expect(r.coverage.unsupported).toBe(1);
    expect(r.coverage.analyzed).toBe(1);
    const rows = await deps.analysis.list("u1", "jadiel054/plutao-os", { limit: 10 });
    const md = rows.find((row) => row.path === "docs/readme.md");
    expect(md?.status).toBe("unsupported");
    expect(md?.summary).not.toContain("analisado completamente");
  });

  it("análise SEMÂNTICA via AST: imports geram relações entre módulos e fatos reais", async () => {
    const importer = [
      "import { pgTable } from 'drizzle-orm/pg-core';",
      "import { helper } from './helper';",
      "export const users = pgTable('users', {});",
      "export async function load() { return fetch('/api/x'); }",
      "export const TOKEN = process.env.API_KEY;",
    ].join("\n");
    const helper = "export function helper() { return 1; }\n".repeat(3);
    const files = { "src/feature/index.ts": importer, "src/feature/helper.ts": helper };
    const shas = { "src/feature/index.ts": "sha-i1", "src/feature/helper.ts": "sha-h1" };
    const { deps } = makeDeps(files, shas, { maxFiles: 10 });
    const r = await walkRepoAnalysis({
      userId: "u1",
      repo: "jadiel054/plutao-os",
      headSha: HEAD_A,
      treeEntries: tree([{ path: "src/feature/index.ts", sha: "sha-i1" }, { path: "src/feature/helper.ts", sha: "sha-h1" }]),
      deps,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rows = await deps.analysis.list("u1", "jadiel054/plutao-os", { limit: 10 });
    const indexRow = rows.find((row) => row.path === "src/feature/index.ts");
    expect(indexRow?.status).toBe("analyzed");
    expect(indexRow?.analysisKind).toBe("ast");
    expect((indexRow?.facts.dbTables ?? []).join(",")).toContain("users");
    expect((indexRow?.facts.imports ?? []).join(",")).toContain("./helper");
    expect((indexRow?.facts.envUsed ?? []).join(",")).toContain("API_KEY");
    expect((indexRow?.relations ?? []).join(",")).toContain("src/feature/helper.ts");
    const helperRow = rows.find((row) => row.path === "src/feature/helper.ts");
    expect(helperRow?.facts.exports ?? []).toContain("helper");
  });

  it("stores indisponíveis recusam o walker (fail-closed, migration 0045)", async () => {
    const { deps } = makeDeps(FILES, SHAS);
    (deps.analysis as { available: () => Promise<boolean> }).available = async () => false;
    const r = await walkRepoAnalysis({
      userId: "u1",
      repo: "jadiel054/plutao-os",
      headSha: HEAD_A,
      treeEntries: tree([{ path: "src/a.ts", sha: "sha-a1" }]),
      deps,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe("STORE_UNAVAILABLE");
  });
});
