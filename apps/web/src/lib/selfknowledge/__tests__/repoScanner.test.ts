import { describe, expect, it } from "vitest";
import {
  createMemoryRepoKnowledgeStore,
  type RepoKnowledgeStore,
} from "../repoStore";
import {
  extractRelativeImports,
  inferModule,
  inferPurpose,
  resolveImportPath,
  runRepoScan,
  type RepoScannerDeps,
} from "../repoScanner";

function makeTree(headSha: string, entries: { path: string; type?: "blob" | "tree"; size?: number }[]) {
  return {
    headSha,
    truncated: false,
    entries: entries.map((e) => ({ path: e.path, type: e.type ?? ("blob" as const), size: e.size })),
  };
}

function baseDeps(overrides: Partial<RepoScannerDeps> = {}): RepoScannerDeps {
  return {
    fetchTree: async () => makeTree("sha-1", [{ path: "README.md" }]),
    store: createMemoryRepoKnowledgeStore(),
    maxRelationFiles: 10,
    ...overrides,
  };
}

describe("repoScanner — scan incremental do repositório", () => {
  it("scan completo persiste caminhos com módulo, propósito e risco", async () => {
    const store = createMemoryRepoKnowledgeStore();
    const deps = baseDeps({
      store,
      fetchTree: async () =>
        makeTree("sha-abc", [
          { path: "apps/web/src/lib/runtime/tools/dispatcher.ts", size: 1000 },
          { path: "apps/web/src/lib/connectors/crypto.ts", size: 500 },
          { path: "docs/CURRENT_STATE.md", size: 200 },
        ]),
    });
    const result = await runRepoScan({ userId: "u1", deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toBe(false);
    expect(result.entriesStored).toBe(3);

    const entries = await store.list("u1", "jadiel054/plutao-os");
    const dispatcher = entries.find((e) => e.path.endsWith("dispatcher.ts"));
    const crypto = entries.find((e) => e.path.endsWith("crypto.ts"));
    expect(dispatcher?.riskTier).toBe("relevant");
    expect(dispatcher?.module).toBe("apps/web/src/lib/runtime");
    expect(dispatcher?.purpose).toBe("tool do runtime agêntico");
    expect(crypto?.riskTier).toBe("critical");
  });

  it("INCREMENTAL: HEAD inalterado ⇒ nada é refeito (skipped=true, zero escritas)", async () => {
    let treeCalls = 0;
    const store = createMemoryRepoKnowledgeStore();
    const deps = baseDeps({
      store,
      fetchTree: async () => {
        treeCalls++;
        return makeTree("sha-1", [{ path: "README.md" }, { path: "docs/a.md" }]);
      },
    });
    const first = await runRepoScan({ userId: "u1", deps });
    expect(first.ok && first.skipped).toBe(false);
    expect(treeCalls).toBe(1);

    const second = await runRepoScan({ userId: "u1", deps });
    expect(second.ok && second.skipped).toBe(true);
    expect(second.ok && second.entriesStored).toBe(0);
    expect(treeCalls).toBe(2);
  });

  it("HEAD mudou ⇒ reescaneia e REMOVE caminhos que saíram da árvore", async () => {
    const store = createMemoryRepoKnowledgeStore();
    let sha = "sha-1";
    const deps = baseDeps({
      store,
      fetchTree: async () =>
        makeTree(sha, sha === "sha-1" ? [{ path: "old.ts" }, { path: "keep.ts" }] : [{ path: "keep.ts" }, { path: "new.ts" }]),
    });
    await runRepoScan({ userId: "u1", deps });
    let entries = await store.list("u1", "jadiel054/plutao-os");
    expect(entries.map((e) => e.path).sort()).toEqual(["keep.ts", "old.ts"]);

    sha = "sha-2";
    await runRepoScan({ userId: "u1", deps });
    entries = await store.list("u1", "jadiel054/plutao-os");
    expect(entries.map((e) => e.path).sort()).toEqual(["keep.ts", "new.ts"]);
    expect(entries.every((e) => e.headSha === "sha-2")).toBe(true);
  });

  it("árvore truncada é RECUSADA (fail-closed: nenhum conhecimento parcial)", async () => {
    const store = createMemoryRepoKnowledgeStore();
    const deps = baseDeps({
      store,
      fetchTree: async () => ({ ...makeTree("sha-1", [{ path: "a.ts" }]), truncated: true }),
    });
    const result = await runRepoScan({ userId: "u1", deps });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("TRUNCATED_TREE");
    expect(await store.list("u1", "jadiel054/plutao-os")).toHaveLength(0);
  });

  it("store indisponível (migration não aplicada) recusa o scan sem quebrar", async () => {
    const store: RepoKnowledgeStore = {
      ...createMemoryRepoKnowledgeStore(),
      available: async () => false,
    };
    const result = await runRepoScan({ userId: "u1", deps: baseDeps({ store }) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("STORE_UNAVAILABLE");
  });

  it("falha no fetchTree propaga como SCAN_FAILED (nada persistido)", async () => {
    const store = createMemoryRepoKnowledgeStore();
    const deps = baseDeps({
      store,
      fetchTree: async () => {
        throw new Error("GitHub não conectado");
      },
    });
    const result = await runRepoScan({ userId: "u1", deps });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("SCAN_FAILED");
    expect(result.error).toContain("GitHub não conectado");
  });

  it("RELAÇÕES: imports de arquivos-chave são resolvidos contra a árvore", async () => {
    const store = createMemoryRepoKnowledgeStore();
    const deps = baseDeps({
      store,
      fetchFile: async (_repo, path) =>
        path === "apps/web/src/lib/runtime/tools/dispatcher.ts"
          ? 'import { runNote } from "./note";\nimport { getDb } from "@/lib/db";\nimport { eq } from "drizzle-orm";\nexport async function x() { await import("./types"); }'
          : null,
      fetchTree: async () =>
        makeTree("sha-1", [
          { path: "apps/web/src/lib/runtime/tools/dispatcher.ts" },
          { path: "apps/web/src/lib/runtime/tools/note.ts" },
          { path: "apps/web/src/lib/runtime/tools/types.ts" },
          { path: "apps/web/src/lib/db.ts" },
        ]),
    });
    const result = await runRepoScan({ userId: "u1", deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.relationsMapped).toBe(1);

    const entries = await store.list("u1", "jadiel054/plutao-os");
    const dispatcher = entries.find((e) => e.path.endsWith("dispatcher.ts"));
    expect(dispatcher?.relations.sort()).toEqual([
      "apps/web/src/lib/db.ts",
      "apps/web/src/lib/runtime/tools/note.ts",
      "apps/web/src/lib/runtime/tools/types.ts",
    ]);
  });

  it("falha ao baixar UM arquivo não derruba o scan estrutural", async () => {
    const store = createMemoryRepoKnowledgeStore();
    const deps = baseDeps({
      store,
      fetchFile: async () => {
        throw new Error("network blip");
      },
      fetchTree: async () =>
        makeTree("sha-1", [
          { path: "apps/web/src/lib/runtime/tools/dispatcher.ts" },
          { path: "apps/web/src/lib/runtime/tools/note.ts" },
        ]),
    });
    const result = await runRepoScan({ userId: "u1", deps });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entriesStored).toBe(2);
    expect(result.relationsMapped).toBe(0);
  });

  it("isolamento por usuário: scans de usuários distintos não se misturam", async () => {
    const store = createMemoryRepoKnowledgeStore();
    const deps = baseDeps({ store });
    await runRepoScan({ userId: "u1", deps });
    expect(await store.list("u2", "jadiel054/plutao-os")).toHaveLength(0);
  });
});

describe("repoScanner — inferências estruturais (puras)", () => {
  it("inferModule identifica módulos arquiteturais do Plutão", () => {
    expect(inferModule("apps/web/src/lib/runtime/tools/github.ts")).toBe("apps/web/src/lib/runtime");
    expect(inferModule("packages/db/src/schema.ts")).toBe("packages/db");
    expect(inferModule("arquivo-solto.ts")).toBe("arquivo-solto.ts");
  });

  it("inferPurpose classifica por convenção", () => {
    expect(inferPurpose("apps/web/src/app/api/missions/route.ts")).toBe("rota de API");
    expect(inferPurpose("apps/web/src/lib/runtime/__tests__/pg/i01SerialSmoke.pg.test.ts")).toContain("teste");
    expect(inferPurpose("packages/db/drizzle/0044_nix_self_knowledge.sql")).toBe("migration do banco");
    expect(inferPurpose("apps/web/public/logo.png")).toBe("asset visual");
  });

  it("extractRelativeImports ignora pacotes externos", () => {
    const imports = extractRelativeImports(
      'import a from "./a";\nimport b from "@/lib/b";\nimport c from "drizzle-orm";\nconst d = await import("../d");'
    );
    expect(imports.sort()).toEqual(["../d", "./a", "@/lib/b"]);
  });

  it("resolveImportPath resolve alias @/ e caminhos relativos com index", () => {
    const known = new Set([
      "apps/web/src/lib/db.ts",
      "apps/web/src/lib/runtime/tools/note.ts",
      "apps/web/src/lib/runtime/tools/note/index.ts",
    ]);
    expect(resolveImportPath("apps/web/src/lib/a.ts", "@/lib/db", known)).toBe("apps/web/src/lib/db.ts");
    expect(resolveImportPath("apps/web/src/lib/runtime/tools/dispatcher.ts", "./note/index", known)).toBe(
      "apps/web/src/lib/runtime/tools/note/index.ts"
    );
    expect(resolveImportPath("apps/web/src/lib/a.ts", "./db", known)).toBe("apps/web/src/lib/db.ts");
    expect(resolveImportPath("apps/web/src/lib/a.ts", "./inexistente", known)).toBeNull();
  });
});
