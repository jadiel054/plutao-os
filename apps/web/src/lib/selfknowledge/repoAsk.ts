/**
 * Consulta em linguagem natural sobre o próprio Plutão, respondida com
 * EVIDÊNCIAS do conhecimento persistido (`repo_analysis` conteúdo +
 * `repo_knowledge` estrutura). Recuperação real por relevância + EXPANSÃO
 * POR RELAÇÕES (grafo de imports, 1 hop) + RECONSTRUÇÃO DE FLUXO por camada
 * (rotas HTTP → serviços → runtime → banco). Quando a evidência é
 * insuficiente ou a cobertura está incompleta, a resposta reconhece a
 * LACUNA explicitamente — nunca certeza com conhecimento parcial.
 */

import { DEFAULT_REPO, type RepoKnowledgeStore } from "./repoStore";
import { type AnalysisCoverage, type RepoAnalysisStore } from "./analysisStore";

const STOPWORDS = new Set([
  "como", "qual", "quais", "onde", "quando", "que", "o", "a", "os", "as", "de", "do", "da", "dos", "das",
  "para", "com", "por", "um", "uma", "em", "no", "na", "nos", "nas", "e", "é", "são", "ser", "está",
  "the", "what", "how", "where", "is", "are", "of", "to", "in", "on", "and", "or", "does", "do",
]);

export function questionKeywords(question: string): string[] {
  return String(question ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9@/_.-]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    .slice(0, 12);
}

type Scored = { path: string; score: number; evidence: string };

/** Mesma normalização da pergunta (NFD, sem acentos) — caso contrário "missão" não casa com "missoes". */
function normalizeText(text: string): string {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Variantes morfológicas simples (pt/en): plural/singular — "missão" casa com "missões" e "missions". */
function keywordVariants(kw: string): string[] {
  const variants = new Set<string>([kw]);
  if (kw.length >= 5) {
    variants.add(kw.replace(/oes$/, "ão"));
    variants.add(kw.replace(/oes$/, "ao"));
    variants.add(kw.replace(/aes$/, "ão"));
    variants.add(kw.replace(/ns$/, "m"));
    variants.add(kw.replace(/s$/, ""));
    variants.add(kw.replace(/ao$/, "oes"));
    variants.add(kw.replace(/ão$/, "oes"));
  }
  return [...variants].filter((v) => v.length >= 4);
}

function scoreText(path: string, haystack: string, keywords: readonly string[]): { score: number; hits: string[] } {
  const lower = normalizeText(haystack);
  const lowerPath = normalizeText(path);
  let score = 0;
  const hits: string[] = [];
  for (const kw of keywords) {
    if (keywordVariants(kw).some((v) => lower.includes(v))) {
      score += kw.length >= 5 ? 2 : 1;
      hits.push(kw);
    }
  }
  if (keywords[0] && keywordVariants(keywords[0]).some((v) => lowerPath.includes(v))) score += 1;
  return { score, hits };
}

/** Camada do sistema inferida dos FATOS reais do arquivo (não do nome). */
type Layer = "api" | "runtime" | "service" | "db" | "structure";
const LAYER_RANK: Record<Layer, number> = { api: 0, service: 1, runtime: 2, db: 3, structure: 4 };

function inferLayer(entry: { facts: { httpRoutes?: string[]; dbTables?: string[]; flows?: string[]; exports?: string[] } }): Layer {
  const facts = entry.facts ?? {};
  if ((facts.httpRoutes ?? []).length > 0) return "api";
  if ((facts.dbTables ?? []).length > 0) return "db";
  const flows = (facts.flows ?? []).join(" ");
  if (/^(queue|bots|llm|db|capability|write)\./.test(flows)) return "runtime";
  if ((facts.exports ?? []).length > 0) return "service";
  return "structure";
}

const MAX_EVIDENCE = 12;

export type RepoAnswer = {
  ok: true;
  question: string;
  answer: string;
  evidence: { path: string; why: string }[];
  coverage: AnalysisCoverage | null;
  /** true = evidência insuficiente ou cobertura incompleta — não tratar como certeza. */
  gap: boolean;
  suggestedAction?: string;
} | {
  ok: false;
  question: string;
  error: string;
};

/**
 * Responde com os trechos de conhecimento mais relevantes + vizinhos por
 * import (1 hop) + fluxo reconstruído por camada + cobertura atual.
 * Honestidade obrigatória: lacuna reconhecida quando a base é parcial.
 */
export async function askRepoKnowledge(opts: {
  userId: string;
  question: string;
  analysis?: RepoAnalysisStore;
  structure?: RepoKnowledgeStore;
  limit?: number;
}): Promise<RepoAnswer> {
  const keywords = questionKeywords(opts.question);
  if (keywords.length === 0) {
    return { ok: false, question: opts.question, error: "pergunta sem termos pesquisáveis" };
  }

  const scored = new Map<string, Scored>();
  /** Registros de análise por path — base para expansão por relações e camadas. */
  const analysisByPath = new Map<string, Awaited<ReturnType<RepoAnalysisStore["list"]>>[number]>();

  if (opts.analysis) {
    if (!(await opts.analysis.available())) {
      return { ok: false, question: opts.question, error: "tabela repo_analysis indisponível (migration 0045 não aplicada?)" };
    }
    const entries = await opts.analysis.list(opts.userId, DEFAULT_REPO, { status: "analyzed", limit: 2000 });
    for (const entry of entries) {
      analysisByPath.set(entry.path, entry);
      const haystack = [
        entry.path,
        entry.summary ?? "",
        JSON.stringify(entry.facts ?? {}),
      ].join(" \n ");
      const { score } = scoreText(entry.path, haystack, keywords);
      if (score > 0) {
        scored.set(entry.path, { path: entry.path, score, evidence: (entry.summary ?? "").slice(0, 300) || `fatos: ${Object.keys(entry.facts ?? {}).join(", ")}` });
      }
    }
  }

  if (opts.structure) {
    const entries = await opts.structure.list(opts.userId, DEFAULT_REPO, { limit: 2000 });
    for (const entry of entries) {
      const haystack = [entry.path, entry.module ?? "", entry.purpose ?? "", entry.relations.join(" ")].join(" \n ");
      const { score } = scoreText(entry.path, haystack, keywords);
      if (score > 0 && !scored.has(entry.path)) {
        scored.set(entry.path, { path: entry.path, score: score * 0.5, evidence: `${entry.purpose ?? "estrutura"}${entry.module ? ` (módulo ${entry.module})` : ""}` });
      }
    }
  }

  const ranked = [...scored.values()].sort((a, b) => b.score - a.score).slice(0, opts.limit ?? 8);
  const coverage = opts.analysis ? await opts.analysis.coverage(opts.userId, DEFAULT_REPO) : null;

  if (ranked.length === 0) {
    return {
      ok: true,
      question: opts.question,
      answer: coverage && coverage.total > 0
        ? `Nenhum trecho do conhecimento corresponde a esta pergunta. Cobertura atual: ${coverage.analyzed}/${coverage.total} arquivos analisados (${coverage.pending} pendentes) — a análise profunda continua progressivamente.`
        : "Conhecimento do repositório ainda vazio — rode self.repo.refresh para iniciar a análise.",
      evidence: [],
      coverage,
      gap: true,
      suggestedAction: "self.repo.refresh para ampliar a análise; se a lacuna persistir, self.research.run para investigar fora do repositório",
    };
  }

  // Expansão por RELAÇÕES (1 hop no grafo de imports): vizinhos dos top hits —
  // arquivos que o hit importa e arquivos que importam o hit.
  const topHits = ranked.slice(0, 5).map((r) => r.path);
  const added = new Set<string>();
  const relationEvidence: { path: string; why: string; score: number }[] = [];
  outer: for (const hit of topHits) {
    const hitEntry = analysisByPath.get(hit);
    const hitImports = new Set<string>([
      ...((hitEntry?.relations ?? []) as readonly string[]),
      ...((hitEntry?.facts.imports ?? []) as readonly string[]),
    ]);
    for (const [path, entry] of analysisByPath) {
      if (added.has(path) || topHits.includes(path)) continue;
      const entryImports = [...((entry.relations ?? []) as readonly string[]), ...((entry.facts.imports ?? []) as readonly string[])];
      const importsHit = entryImports.some((imp) => imp === hit || hit.endsWith(imp) || imp.endsWith(path));
      const hitImportsIt = [...hitImports].some((imp) => imp === path || path.endsWith(imp) || imp.endsWith(entry.path));
      if (importsHit || hitImportsIt) {
        added.add(path);
        relationEvidence.push({
          path,
          why: `relação de import com ${hit.split("/").pop()} (${importsHit ? "importa" : "importado por"})`,
          score: 0.5,
        });
      }
      if (topHits.length + added.size >= MAX_EVIDENCE) break outer;
    }
  }

  const allEvidence = [
    ...ranked.map((r) => ({ path: r.path, why: r.evidence, score: r.score })),
    ...relationEvidence,
  ]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_EVIDENCE);

  // Reconstrução de FLUXO: ordena pela camada inferida dos fatos
  // (rotas HTTP → serviços → runtime → banco), depois por relevância.
  const layerOf = (path: string): Layer => {
    const entry = analysisByPath.get(path);
    return entry ? inferLayer(entry) : "structure";
  };
  const ordered = [...allEvidence].sort((a, b) => {
    const layerDiff = LAYER_RANK[layerOf(a.path)] - LAYER_RANK[layerOf(b.path)];
    return layerDiff !== 0 ? layerDiff : b.score - a.score;
  });

  const coverageIncomplete = coverage
    ? coverage.pending > 0 || coverage.failed > 0 || coverage.partial > 0
    : false;
  const gap = ordered.length < 2 || coverageIncomplete;
  const suggestedAction = coverageIncomplete
    ? "self.repo.refresh para continuar a análise progressiva dos arquivos pendentes antes de concluir"
    : ordered.length < 2
      ? "evidência única — iniciar investigação mais profunda (self.research.run) antes de agir"
      : undefined;

  const partial = coverage ? coverage.pending > 0 || coverage.failed > 0 : false;
  const flowLine = ordered.length >= 2
    ? `\nFluxo reconstruído (por camada): ${ordered.slice(0, 6).map((e) => `${e.path.split("/").pop()} [${layerOf(e.path)}]`).join(" → ")}`
    : "";
  const lines = ordered.map((r, i) => `${i + 1}. ${r.path} — ${r.why}`);
  const answer = [
    `Resposta baseada em ${ordered.length} evidência(s) do código:`,
    ...lines,
    flowLine,
    partial && coverage
      ? `ATENÇÃO: cobertura parcial (${coverage.analyzed}/${coverage.total} analisados, ${coverage.pending} pendentes, ${coverage.failed} falhas) — a resposta pode ficar mais completa conforme a análise avança.`
      : "",
    suggestedAction ? `LACUNA: ${suggestedAction}` : "",
  ].filter(Boolean).join("\n");

  return {
    ok: true,
    question: opts.question,
    answer,
    evidence: ordered.map((r) => ({ path: r.path, why: r.why })),
    coverage,
    gap,
    suggestedAction,
  };
}
