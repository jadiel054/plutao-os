/**
 * Consulta em linguagem natural sobre o próprio Plutão, respondida com
 * EVIDÊNCIAS do conhecimento persistido (`repo_analysis` conteúdo +
 * `repo_knowledge` estrutura). Recuperação real por relevância — não
 * inferência a partir de nomes de arquivo.
 */

import { DEFAULT_REPO, type RepoKnowledgeStore } from "./repoStore";
import type { RepoAnalysisStore } from "./analysisStore";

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

function scoreText(path: string, haystack: string, keywords: readonly string[]): { score: number; hits: string[] } {
  const lower = haystack.toLowerCase();
  let score = 0;
  const hits: string[] = [];
  for (const kw of keywords) {
    if (lower.includes(kw)) {
      score += kw.length >= 5 ? 2 : 1;
      hits.push(kw);
    }
  }
  if (path.toLowerCase().includes(keywords[0] ?? "\u0000")) score += 1;
  return { score, hits };
}

export type RepoAnswer = {
  ok: true;
  question: string;
  answer: string;
  evidence: { path: string; why: string }[];
  coverage: { total: number; analyzed: number; pending: number; failed: number } | null;
} | {
  ok: false;
  question: string;
  error: string;
};

/**
 * Responde com os trechos de conhecimento mais relevantes + cobertura atual.
 * Honestidade obrigatória: se a cobertura ainda está parcial, a resposta DIZ
 * que é parcial.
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

  if (opts.analysis) {
    if (!(await opts.analysis.available())) {
      return { ok: false, question: opts.question, error: "tabela repo_analysis indisponível (migration 0045 não aplicada?)" };
    }
    const entries = await opts.analysis.list(opts.userId, DEFAULT_REPO, { status: "analyzed", limit: 2000 });
    for (const entry of entries) {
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
    };
  }

  const partial = coverage ? coverage.pending > 0 || coverage.failed > 0 : false;
  const lines = ranked.map((r, i) => `${i + 1}. ${r.path} — ${r.evidence}`);
  const answer = [
    `Resposta baseada em ${ranked.length} evidência(s) do código:`,
    ...lines,
    partial && coverage
      ? `ATENÇÃO: cobertura parcial (${coverage.analyzed}/${coverage.total} analisados, ${coverage.pending} pendentes, ${coverage.failed} falhas) — a resposta pode ficar mais completa conforme a análise avança.`
      : "",
  ].filter(Boolean).join("\n");

  return {
    ok: true,
    question: opts.question,
    answer,
    evidence: ranked.map((r) => ({ path: r.path, why: r.evidence })),
    coverage,
  };
}
