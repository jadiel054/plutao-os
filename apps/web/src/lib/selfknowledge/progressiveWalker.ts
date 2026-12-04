/**
 * Walker progressivo de cobertura TOTAL do repositório.
 *
 * Garantias (exigência da frente):
 *   - UNIVERSAL: todo arquivo analisável entra na fila de conhecimento —
 *     nenhuma heurística de seleção limita a cobertura. O orçamento por
 *     execução (maxFiles/maxBytes) divide o trabalho em execuções, com
 *     CHECKPOINT persistido (cursor = último caminho processado).
 *   - RETOMÁVEL: execução interrompida retoma exatamente de onde parou
 *     (cursor), sem repetir arquivos já analisados no mesmo blob_sha.
 *   - INCREMENTAL: quando o HEAD muda, apenas os arquivos cujo blob_sha
 *     mudou voltam para `pending` (comparação por arquivo, não por repo).
 *   - HONESTO: `coverage()` expõe total/analyzed/pending/failed — nunca
 *     amostra é apresentada como conhecimento completo.
 */

import { isAnalyzablePath, analyzeContent } from "./contentAnalyzer";
import {
  createMemoryRepoAnalysisStore,
  createMemoryRepoScanStateStore,
  type RepoAnalysisStore,
  type RepoScanStateStore,
} from "./analysisStore";
import { extractRelativeImports, resolveImportPath } from "./repoScanner";

export type WalkerTreeEntry = { path: string; type: "blob" | "tree"; size?: number };

export type WalkerDeps = {
  analysis: RepoAnalysisStore;
  scanState: RepoScanStateStore;
  fetchFile: (repo: string, path: string) => Promise<string | null>;
  knownPaths: ReadonlySet<string>;
  maxFiles?: number;
  maxBytes?: number;
  now?: () => Date;
};

export type WalkResult =
  | {
      ok: true;
      headSha: string;
      processed: number;
      analyzed: number;
      failed: number;
      cursorPath: string | null;
      coverage: { total: number; analyzed: number; pending: number; failed: number };
      complete: boolean;
    }
  | { ok: false; code: "STORE_UNAVAILABLE" | "WALK_FAILED"; error: string };

/** Ordem determinística: mais profundos/pequenos primeiro, estável por caminho. */
export function orderForWalk(paths: readonly string[]): string[] {
  return [...paths].sort((a, b) => {
    const da = a.split("/").length;
    const db = b.split("/").length;
    if (da !== db) return da - db;
    return a.localeCompare(b);
  });
}

/** Caminhos analisáveis do HEAD (blobs), já filtrando binários/gerados. */
export function analyzablePaths(entries: readonly WalkerTreeEntry[]): string[] {
  return entries.filter((e) => e.type === "blob" && isAnalyzablePath(e.path)).map((e) => e.path);
}

/**
 * Executa um passo do walker com orçamento. Idempotente e retomável.
 * Conteúdo não textual/indisponível marca `failed` com motivo — nunca
 * "analisado" sem ter sido lido.
 */
export async function walkRepoAnalysis(opts: {
  userId: string;
  repo: string;
  headSha: string;
  treeEntries: readonly WalkerTreeEntry[];
  deps: WalkerDeps;
}): Promise<WalkResult> {
  const { deps } = opts;
  try {
    if (!(await deps.analysis.available()) || !(await deps.scanState.available())) {
      return { ok: false, code: "STORE_UNAVAILABLE", error: "tabelas repo_analysis/repo_scan_state indisponíveis (migration 0045 não aplicada?) — walker recusado (fail-closed)" };
    }

    const candidates = analyzablePaths(opts.treeEntries).filter((p) => deps.knownPaths.has(p));
    const blobByPath: Record<string, string> = {};
    for (const e of opts.treeEntries) {
      if (e.type === "blob") blobByPath[e.path] = String((e as { sha?: string }).sha ?? "");
    }

    await deps.analysis.ensurePending(opts.userId, opts.repo, opts.headSha, candidates, blobByPath);

    const state = await deps.scanState.get(opts.userId, opts.repo);
    const maxFiles = Math.max(1, deps.maxFiles ?? 40);
    const maxBytes = Math.max(1, deps.maxBytes ?? 1_500_000);

    // Fila: pendências (analyzed com blob igual é pulado), retomando do cursor.
    const pending = (await deps.analysis.list(opts.userId, opts.repo, { status: "pending" }))
      .map((r) => r.path)
      .filter((p) => candidates.includes(p));
    const ordered = orderForWalk(pending);
    const cursorIdx = state?.cursorPath ? ordered.indexOf(state.cursorPath) + 1 : 0;
    const queue = cursorIdx > 0 ? ordered.slice(cursorIdx) : ordered;

    let analyzed = 0;
    let failed = 0;
    let bytesUsed = 0;
    let processed = 0;
    let lastPath: string | null = state?.cursorPath ?? null;

    for (const path of queue) {
      if (processed >= maxFiles || bytesUsed >= maxBytes) break;

      let content: string | null = null;
      try {
        content = await deps.fetchFile(opts.repo, path);
      } catch (err) {
        await deps.analysis.upsert(opts.userId, opts.repo, opts.headSha, {
          path,
          status: "failed",
          lastError: err instanceof Error ? err.message : String(err),
        });
        failed++;
        processed++;
        lastPath = path;
        continue;
      }

      if (content === null) {
        await deps.analysis.upsert(opts.userId, opts.repo, opts.headSha, {
          path,
          status: "failed",
          lastError: "conteúdo indisponível (fetch retornou null)",
        });
        failed++;
        processed++;
        lastPath = path;
        continue;
      }

      bytesUsed += content.length;
      const analysis = analyzeContent(path, content);
      const relations = analysis.facts.imports
        .map((spec) => resolveImportPath(path, spec, deps.knownPaths))
        .filter((v): v is string => Boolean(v));
      await deps.analysis.upsert(opts.userId, opts.repo, opts.headSha, {
        path,
        blobSha: blobByPath[path] ?? null,
        status: "analyzed",
        summary: analysis.summary,
        facts: analysis.facts,
        relations,
        bytes: content.length,
      });
      analyzed++;
      processed++;
      lastPath = path;
    }

    const coverage = await deps.analysis.coverage(opts.userId, opts.repo);
    const complete = coverage.total > 0 && coverage.pending === 0;
    await deps.scanState.save(opts.userId, opts.repo, {
      lastHeadSha: opts.headSha,
      cursorPath: complete ? null : lastPath,
      coverageTotal: coverage.total,
      coverageAnalyzed: coverage.analyzed,
      coverageFailed: coverage.failed,
      lastFullScanAt: complete ? (deps.now ?? (() => new Date()))().toISOString() : undefined,
    });

    return {
      ok: true,
      headSha: opts.headSha,
      processed,
      analyzed,
      failed,
      cursorPath: complete ? null : lastPath,
      coverage,
      complete,
    };
  } catch (err) {
    return { ok: false, code: "WALK_FAILED", error: err instanceof Error ? err.message : String(err) };
  }
}

/** Memória por padrão: testes injetam os stores que quiserem. */
export function createDefaultWalkerDeps(partial: Partial<WalkerDeps> & Pick<WalkerDeps, "fetchFile" | "knownPaths">): WalkerDeps {
  return {
    analysis: createMemoryRepoAnalysisStore(),
    scanState: createMemoryRepoScanStateStore(),
    maxFiles: 40,
    maxBytes: 1_500_000,
    ...partial,
  };
}

export { extractRelativeImports };
