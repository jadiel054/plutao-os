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

import { isAnalyzablePath, analyzeContentDeep } from "./contentAnalyzer";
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
      partial: number;
      unsupported: number;
      failed: number;
      cursorPath: string | null;
      coverage: {
        total: number;
        analyzed: number;
        partial: number;
        unsupported: number;
        skipped: number;
        pending: number;
        failed: number;
      };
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

    // Excluídos INTENCIONAIS (binário/gerado/lock) entram como `skipped` — a
    // cobertura mostra o que foi excluído, nunca desaparece do total.
    const skippedPaths = opts.treeEntries
      .filter((e) => e.type === "blob" && !isAnalyzablePath(e.path))
      .map((e) => e.path);
    const alreadyKnown = new Set((await deps.analysis.list(opts.userId, opts.repo, { limit: 10_000 })).map((r) => r.path));
    const toSkip = skippedPaths.filter((p) => !alreadyKnown.has(p));
    if (toSkip.length > 0) {
      await deps.analysis.upsertMany(
        opts.userId,
        opts.repo,
        opts.headSha,
        toSkip.map((path) => ({
          path,
          blobSha: blobByPath[path] ?? null,
          status: "skipped" as const,
          summary: "excluído intencionalmente (binário/gerado/lock) — sem análise", 
        }))
      );
    }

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
    let partial = 0;
    let unsupported = 0;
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
      const analysis = await analyzeContentDeep(path, content);
      const relations = analysis.facts.imports
        .map((spec) => resolveImportPath(path, spec, deps.knownPaths))
        .filter((v): v is string => Boolean(v));
      const status =
        analysis.depth === "full" ? "analyzed" : analysis.depth === "partial" ? "partial" : "unsupported";
      await deps.analysis.upsert(opts.userId, opts.repo, opts.headSha, {
        path,
        blobSha: blobByPath[path] ?? null,
        status,
        analysisKind: analysis.kind,
        summary: analysis.depthNote ? `${analysis.summary} [${analysis.depthNote}]` : analysis.summary,
        facts: analysis.facts,
        relations,
        bytes: content.length,
      });
      if (status === "analyzed") analyzed++;
      else if (status === "partial") partial++;
      else unsupported++;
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
      coveragePartial: coverage.partial,
      coverageUnsupported: coverage.unsupported,
      coverageSkipped: coverage.skipped,
      coverageFailed: coverage.failed,
      lastFullScanAt: complete ? (deps.now ?? (() => new Date()))().toISOString() : undefined,
    });

    return {
      ok: true,
      headSha: opts.headSha,
      processed,
      analyzed,
      partial,
      unsupported,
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
